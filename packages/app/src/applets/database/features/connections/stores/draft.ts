import type {
  ConnectionConfig,
  ConnectionDraft,
  ConnectionFieldSpec,
  DriverInfo,
  SslConfig,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';

import type { FormRequest } from './ui';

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
    ssl: usesTls(driver) ? { ...noTls(), mode: 'prefer' } : noTls(),
    ssh: null,
    options: defaultOptions(driver),
    secretPolicy: {},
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
    options: copy.options,
    secretPolicy: copy.secretPolicy,
  };
}

/** Switches engines, keeping what carries over (name, identity, host, user) and resetting engine defaults. */
export function withEngine(draft: FormDraft, from: DriverInfo | null, to: DriverInfo): FormDraft {
  const portWasDefault = draft.port === null || draft.port === from?.defaultPort;
  return {
    ...draft,
    engine: to.engine,
    port: portWasDefault ? to.defaultPort : draft.port,
    options: defaultOptions(to),
    ssl: usesTls(to)
      ? draft.ssl.mode === 'disable' && !usesTls(from ?? to)
        ? { ...noTls(), mode: 'prefer' }
        : draft.ssl
      : noTls(),
  };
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

  async function start(core: CoreClient, request: FormRequest): Promise<void> {
    draft.value = null;
    original.value = null;
    if (drivers.value.length === 0) drivers.value = await core.drivers.list();
    if (request.connectionId !== null) {
      const config = await core.connections.get({ id: request.connectionId });
      original.value = config;
      draft.value = draftFromConfig(config);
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
  }

  function setEngine(engine: string): void {
    const to = drivers.value.find((d) => d.engine === engine);
    if (!draft.value || !to) return;
    draft.value = withEngine(draft.value, driver.value, to);
  }

  function reset(): void {
    draft.value = null;
    original.value = null;
  }

  return { draft, original, drivers, driver, start, setEngine, reset };
});
