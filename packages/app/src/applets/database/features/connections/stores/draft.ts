import {
  PRE_CONNECT_LIMITS,
  type ConnectionConfig,
  type ConnectionDraft,
  type ConnectionFieldSpec,
  type DriverInfo,
  type EnvPasswordSource,
  type PreConnectCommand,
  type SecretKey,
  type SecretPolicy,
  type Server,
  type SshConfigHost,
  type SshHop,
  type SslConfig,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';

import { hopOf, withHop } from '../composables/secrets';
import type { FormRequest } from './ui';

export const MAX_HOPS = 5;

export const blankHop = (): SshHop => ({
  alias: null,
  host: null,
  port: null,
  user: null,
  auth: 'auto',
  keyFile: null,
});

// The connection form's draft (WP 1.11 scope item 2). Secret values never live here: SecretField keeps what the user
// types outside any store and the form adds it to the draft only when it calls the core (Task 3).

/** What a new connection starts as, when that driver is installed. */
const DEFAULT_ENGINE = 'postgres';

export type FormDraft = Omit<ConnectionDraft, 'secrets' | 'id' | 'order'>;

type FieldKey = ConnectionFieldSpec['key'];
type PlainKey = 'host' | 'port' | 'socketPath' | 'database' | 'user' | 'file';

const noTls = (): SslConfig => ({ mode: 'disable', caFile: null, certFile: null, keyFile: null });

const optionName = (key: FieldKey): string | null => (key.startsWith('options.') ? key.slice(8) : null);

/** The options a driver declares, at their defaults. */
function defaultOptions(driver: DriverInfo): Record<string, string> {
  const options: Record<string, string> = {};
  for (const field of driver.fields) {
    const name = optionName(field.key);
    if (name !== null && field.defaultValue !== undefined) options[name] = String(field.defaultValue);
  }
  return options;
}

const usesTls = (driver: DriverInfo): boolean => driver.defaultPort !== null;

/**
 * The TLS mode a new connection starts with where it isn't prefer, as the driver reads a URL without one: ClickHouse
 * Cloud's certificates chain to public CAs, and prefer is refused through a tunnel (WP 5.5).
 */
const DEFAULT_TLS: Partial<Record<string, SslConfig['mode']>> = { clickhouse: 'verify-full' };

/** The engine's TLS mode for a new connection: none for a file, prefer unless the driver verifies by default. */
const defaultTlsMode = (driver: DriverInfo): SslConfig['mode'] =>
  usesTls(driver) ? (DEFAULT_TLS[driver.engine] ?? 'prefer') : 'disable';

/** Whether the engine signs in with a password (SQLite doesn't): only then can a command's output provide one. */
export const takesPassword = (driver: DriverInfo | null): boolean =>
  driver?.fields.some((field) => field.kind === 'password') ?? false;

/** A pre-connect environment variable as the form shows it: names may be blank or invalid while typed. */
export interface EnvRow {
  name: string;
  value: string;
}

export const envRowsOf = (command: PreConnectCommand | null | undefined): EnvRow[] =>
  Object.entries(command?.env ?? {}).map(([name, value]) => ({ name, value }));

/** What the rows store: named rows only (the form refuses a repeated name). */
const envOf = (rows: readonly EnvRow[]): Record<string, string> =>
  Object.fromEntries(rows.filter((row) => row.name !== '').map((row) => [row.name, row.value]));

/** A new pre-connect command (database 1.x §7.1): its output is the password where the engine takes one. */
export const blankPreConnect = (driver: DriverInfo | null): PreConnectCommand => ({
  command: '',
  args: [],
  env: {},
  cwd: null,
  output: takesPassword(driver) ? 'password' : 'none',
  timeoutSeconds: PRE_CONNECT_LIMITS.timeoutDefault,
});

export function blankDraft(driver: DriverInfo, groupId: string | null = null): FormDraft {
  return {
    name: '',
    engine: driver.engine,
    groupId,
    color: null,
    environment: 'development',
    safeMode: 'default',
    host: null,
    port: driver.defaultPort,
    socketPath: null,
    database: null,
    user: null,
    file: null,
    ssl: { ...noTls(), mode: defaultTlsMode(driver) },
    ssh: null,
    options: defaultOptions(driver),
    secretPolicy: {},
    startupSql: null,
    preConnect: null,
  };
}

export function draftFromConfig(config: ConnectionConfig): FormDraft {
  const copy = structuredClone(config);
  return {
    name: copy.name,
    engine: copy.engine,
    groupId: copy.groupId,
    color: copy.color,
    environment: copy.environment,
    safeMode: copy.safeMode,
    host: copy.host,
    port: copy.port,
    socketPath: copy.socketPath,
    database: copy.database,
    user: copy.user,
    file: copy.file,
    ssl: copy.ssl,
    ssh: copy.ssh,
    sshServerId: copy.sshServerId ?? null,
    options: copy.options,
    secretPolicy: copy.secretPolicy,
    // Saving replaces the stored connection, so both travel with every edit (database 1.x §7.2).
    startupSql: copy.startupSql ?? null,
    preConnect: copy.preConnect ?? null,
  };
}

/** The draft as connections.save and .test take it: blank startup SQL is none. */
export function sendable(draft: FormDraft): FormDraft {
  return { ...draft, startupSql: draft.startupSql?.trim() ? draft.startupSql : null };
}

/**
 * Switches engines, keeping what carries over (name, identity, host, user, startup SQL, the pre-connect command) and
 * resetting engine defaults. An engine without a password can't take one from the command (§7.1). The TLS mode follows
 * the engine while it is the old engine's default; a mode the user chose stays, and so do certificate files.
 */
export function withEngine(draft: FormDraft, from: DriverInfo | null, to: DriverInfo): FormDraft {
  const portWasDefault = draft.port === null || draft.port === from?.defaultPort;
  const command = draft.preConnect;
  return {
    ...draft,
    preConnect: command && !takesPassword(to) ? { ...command, output: 'none' } : (command ?? null),
    engine: to.engine,
    port: portWasDefault ? to.defaultPort : draft.port,
    options: defaultOptions(to),
    ssl: !usesTls(to)
      ? noTls()
      : from && draft.ssl.mode === defaultTlsMode(from)
        ? { ...draft.ssl, mode: defaultTlsMode(to) }
        : draft.ssl,
  };
}

/**
 * Hunt 5, design call 10: whether a draft holds what folds under "More" yet differs from a new connection's, another
 * TLS mode, so a form a URL filled opens More to show it. The port is beside the host since board NebAdd.
 */
export const fillsMore = (draft: FormDraft, driver: DriverInfo): boolean =>
  draft.ssl.mode !== defaultTlsMode(driver);

/** A file's name without its last extension: `shop.db` is "shop" (a leading dot names no extension). */
export function fileStem(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** A driver field's value in the draft ('password' is a secret and has none). */
export function fieldValue(draft: FormDraft, key: FieldKey): string | number | null {
  const name = optionName(key);
  if (name !== null) return draft.options[name] ?? null;
  if (key === 'password') return null;
  return draft[key as PlainKey];
}

export function setFieldValue(draft: FormDraft, key: FieldKey, value: string | number | null): void {
  const name = optionName(key);
  if (name !== null) {
    if (value === null || value === '') delete draft.options[name];
    else draft.options[name] = String(value);
    return;
  }
  if (key === 'password') return;
  if (key === 'port') draft.port = value === null || value === '' ? null : Number(value);
  else draft[key as Exclude<PlainKey, 'port'>] = value === null || value === '' ? null : String(value);
}

export const useConnectionDraftStore = defineStore('connections.draft', () => {
  const draft = ref<FormDraft | null>(null);
  /** The saved connection being edited; null for a new one. */
  const original = shallowRef<ConnectionConfig | null>(null);
  const drivers = shallowRef<DriverInfo[]>([]);
  const driver = computed(() => drivers.value.find((d) => d.engine === draft.value?.engine) ?? null);
  /** The secret store can't protect secrets (Linux without a keyring): new secrets default to "ask". */
  const weak = shallowRef(false);
  const sshHosts = shallowRef<SshConfigHost[]>([]);
  /** The saved Servers a connection can tunnel through (2.55.0), kept current by `servers.changed`. */
  const servers = shallowRef<Server[]>([]);
  /** For each hop on screen, its index when the form opened (null = added since): stored hop secrets follow it. */
  const hopOrigins = ref<(number | null)[]>([]);
  /** The pre-connect command's variables on screen; the draft's `env` follows them. */
  const envRows = ref<EnvRow[]>([]);
  /** The command's output signs in, so the password field has nothing to do (§7.1). */
  const passwordFromCommand = computed(() => (draft.value?.preConnect?.output ?? 'none') !== 'none');
  /**
   * B7: the password is the site's `.env`'s, which the core reads on Test and Save; 2.84.0: or the one an agent
   * proposed, which the core holds. Null once the user types one.
   */
  const passwordFromEnv = shallowRef<EnvPasswordSource | null>(null);
  /** The name a new connection took from its file (nameAfterFile); null once there is none. */
  const fileName = shallowRef<string | null>(null);

  async function start(core: CoreClient, request: FormRequest): Promise<void> {
    draft.value = null;
    original.value = null;
    fileName.value = null;
    const proposal = request.fromProposal;
    passwordFromEnv.value =
      request.fromEnv?.form.passwordFrom ??
      (proposal?.hasPassword ? { kind: 'proposal', proposalId: proposal.proposalId } : null);
    // Listed each time the form opens: a driver installed or removed since (WP 5.2) shows as it is now.
    const [list, info, hosts, saved] = await Promise.all([
      core.drivers.list(),
      core.app.info(),
      core.ssh.configHosts().catch(() => []),
      core.servers.list().catch(() => []),
    ]);
    drivers.value = list;
    weak.value = info.secretStorage.weak || !info.secretStorage.available;
    sshHosts.value = hosts;
    servers.value = saved;
    if (request.connectionId !== null) {
      const config = await core.connections.get({ id: request.connectionId });
      original.value = config;
      draft.value = draftFromConfig(config);
      hopOrigins.value = (config.ssh?.hops ?? []).map((_, i) => i);
      envRows.value = envRowsOf(config.preConnect);
      return;
    }
    const engine = request.initial?.engine;
    const chosen =
      drivers.value.find((d) => d.engine === engine) ??
      drivers.value.find((d) => d.engine === DEFAULT_ENGINE) ??
      drivers.value[0];
    if (!chosen) return;
    const blank = blankDraft(chosen, request.groupId ?? null);
    // Secrets never go into the draft store; the form's secret fields take them (composables/url-paste.ts).
    const initial = Object.fromEntries(
      Object.entries(request.initial ?? {}).filter(([key]) => !['secrets', 'id', 'order'].includes(key)),
    ) as Partial<FormDraft>;
    draft.value = {
      ...blank,
      ...initial,
      ssl: initial.ssl ?? blank.ssl,
      options: { ...blank.options, ...initial.options },
    };
    hopOrigins.value = (draft.value.ssh?.hops ?? []).map(() => null);
    envRows.value = envRowsOf(draft.value.preConnect);
  }

  const policyOf = (key: SecretKey): SecretPolicy =>
    draft.value?.secretPolicy[key] ?? (weak.value ? 'ask' : 'store');

  /** Whether a stored secret still belongs where it was saved (a hop secret whose hop moved does not). */
  const stillValid = (key: SecretKey): boolean => {
    const hop = hopOf(key);
    return hop === null || hopOrigins.value[hop] === hop;
  };

  const isStored = (key: SecretKey): boolean =>
    (original.value?.storedSecrets.includes(key) ?? false) && stillValid(key);

  /** Reorders hops: `order[newIndex]` is the old index, -1 for a new hop. Returns `order` for the secret bag. */
  function permute(order: number[]): number[] {
    const d = draft.value;
    if (!d) return order;
    const hops = d.ssh?.hops ?? [];
    const next = order.map((from) => (from === -1 ? blankHop() : (hops[from] ?? blankHop())));
    d.ssh = next.length === 0 ? null : { hops: next };
    hopOrigins.value = order.map((from) => (from === -1 ? null : (hopOrigins.value[from] ?? null)));
    const policy: Partial<Record<SecretKey, SecretPolicy>> = {};
    for (const [key, value] of Object.entries(d.secretPolicy) as [SecretKey, SecretPolicy][]) {
      const hop = hopOf(key);
      if (hop === null) policy[key] = value;
      else if (order.includes(hop)) policy[withHop(key, order.indexOf(hop))] = value;
    }
    d.secretPolicy = policy;
    return order;
  }

  const hopCount = (): number => draft.value?.ssh?.hops.length ?? 0;
  const identity = (): number[] => Array.from({ length: hopCount() }, (_, i) => i);

  const addHop = (): number[] => (hopCount() >= MAX_HOPS ? identity() : permute([...identity(), -1]));
  const removeHop = (index: number): number[] => permute(identity().filter((i) => i !== index));
  function moveHop(index: number, delta: -1 | 1): number[] {
    const order = identity();
    const to = index + delta;
    if (to < 0 || to >= order.length) return order;
    [order[index], order[to]] = [to, index];
    return permute(order);
  }
  /** Whether the connection tunnels through SSH: its own hops or a saved Server. */
  const sshOn = computed(() => hopCount() > 0 || Boolean(draft.value?.sshServerId));

  /**
   * Tunnels through the saved Server `serverId`, or through the connection's own hops (one empty hop when it has none)
   * for null. The two never go together (`sshRouteConflict`). Returns the hop order for the secret bag.
   */
  function setRoute(serverId: string | null): number[] {
    if (!draft.value) return [];
    draft.value.sshServerId = serverId;
    if (serverId !== null) return permute([]);
    return hopCount() === 0 ? permute([-1]) : identity();
  }

  /** Turns SSH on (the first saved Server, else one empty hop) or off (neither). */
  function setSsh(on: boolean): number[] {
    if (on) return sshOn.value ? identity() : setRoute(servers.value[0]?.id ?? null);
    if (draft.value) draft.value.sshServerId = null;
    return permute([]);
  }

  async function refreshServers(core: CoreClient): Promise<void> {
    servers.value = await core.servers.list().catch(() => servers.value);
  }

  /** Turns the pre-connect command on (a blank one) or off (none). */
  function setPreConnect(on: boolean): void {
    if (!draft.value) return;
    draft.value.preConnect = on ? (draft.value.preConnect ?? blankPreConnect(driver.value)) : null;
    envRows.value = envRowsOf(draft.value.preConnect);
  }

  /** Changes the variable rows and writes the draft's `env` from them. */
  function editEnv(change: (rows: EnvRow[]) => EnvRow[]): void {
    const command = draft.value?.preConnect;
    if (!command) return;
    envRows.value = change(envRows.value.map((row) => ({ ...row })));
    command.env = envOf(envRows.value);
  }
  const addEnv = (): void =>
    editEnv((rows) => (rows.length >= PRE_CONNECT_LIMITS.env ? rows : [...rows, { name: '', value: '' }]));
  const removeEnv = (index: number): void => editEnv((rows) => rows.filter((_, i) => i !== index));
  const setEnv = (index: number, patch: Partial<EnvRow>): void =>
    editEnv((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  function setEngine(engine: string): void {
    const to = drivers.value.find((d) => d.engine === engine);
    if (!draft.value || !to) return;
    draft.value = withEngine(draft.value, driver.value, to);
  }

  /**
   * Hunt 5, design call 8: a new connection's name follows its file (shop.db: "shop") while the name is empty or still
   * the one the file gave it, so a name the user typed stays.
   */
  function nameAfterFile(): void {
    const current = draft.value;
    if (!current || original.value !== null) return;
    if (current.name !== '' && current.name !== fileName.value) return;
    current.name = current.file ? fileStem(current.file) : '';
    fileName.value = current.name;
  }

  function reset(): void {
    draft.value = null;
    original.value = null;
    fileName.value = null;
    passwordFromEnv.value = null;
    hopOrigins.value = [];
    envRows.value = [];
  }

  return {
    draft,
    original,
    drivers,
    driver,
    weak,
    sshHosts,
    servers,
    sshOn,
    hopOrigins,
    envRows,
    passwordFromCommand,
    passwordFromEnv,
    start,
    setEngine,
    nameAfterFile,
    reset,
    policyOf,
    stillValid,
    isStored,
    addHop,
    removeHop,
    moveHop,
    setSsh,
    setRoute,
    refreshServers,
    setPreConnect,
    addEnv,
    removeEnv,
    setEnv,
  };
});
