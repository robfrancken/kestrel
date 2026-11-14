import { createHash } from 'node:crypto';

import {
  defaultSettings,
  EnvironmentTagSchema,
  RISK_CLASSES,
  rungRank,
  SafeModeLevelSchema,
  type ConnectionConfig,
  type SafetyLadder,
  type SettingKey,
  type Settings,
  type SyncHoldReason,
} from '@suite/contracts';

import { effectiveLevel } from '#core/runtime/levels';
import type { AppStore } from '#core/store/types';
import { canonicalJson } from '#core/util/canonical';
import type { GuardInput } from './engine';
import type { PortableConnection } from './entities/connections';

// Holds (WP 5.20 plan §3.4; briefs/sync-plan.md changes 3, 4 and 7; review of #492): a version from the folder that
// won the decision waits for the user here, instead of being applied, when it would run code here (`runsCode`), send
// a credential this computer holds to a new endpoint (`endpointWithSecret`), lower this computer's protection
// (`lowersProtection`), or delete more than half of a kind here (`bulkDelete`). Anyone who can write the folder can
// write a version, so each check compares with this computer's own entity and settings, never with the folder's.

/**
 * Where a connection reaches, as a SHA-256 of its portable fields: engine, host, port, user, TLS mode, every option
 * but those of kind file (the portable data has none), each hop's identity, the tunnel without its kubeconfig (the
 * portable data has none), the sign-in, and the saved Server it tunnels through. A sealed secret is bound to it
 * (crypto.ts secretAad).
 */
export function endpointOf(config: PortableConnection): string {
  return createHash('sha256')
    .update(
      canonicalJson([
        config.engine,
        config.host,
        config.port,
        config.user,
        config.ssl.mode,
        config.options,
        (config.ssh?.hops ?? []).map((hop) => [hop.alias, hop.host, hop.port, hop.user]),
        config.tunnel ?? null,
        config.auth ?? null,
        // 2.55.0: only when set, so the secrets sealed for every other connection still open.
        ...(config.sshServerId ? [config.sshServerId] : []),
      ]),
    )
    .digest('base64url');
}

export interface GuardDeps {
  store: Pick<AppStore, 'connections' | 'secrets' | 'settings'>;
  /**
   * Whether `sealed` is a replacement for connection `id`'s `key` under `endpoint` (secrets.ts): it opens there, it
   * isn't the value already stored here (that one going to a new host is no replacement), and this computer would store
   * it (policy `store`, a keyring that isn't weak). False without the key.
   */
  replaces(id: string, key: string, sealed: string, endpoint: string): boolean;
  /** Whether the engine's driver asks for a password (its `password` field): one the user would type for a new host. */
  needsPassword(engine: string): boolean;
}

const TLS_MODES = ['disable', 'prefer', 'require', 'verify-ca', 'verify-full'] as const;
const KEEP_OUTPUT = ['none', 'unprotected', 'all'] as const;
/** Hop sign-ins that offer this computer's keys: `auto` tries the agent and the default keys too. */
const KEY_AUTH = new Set(['agent', 'key', 'auto']);

const rank = (list: readonly string[], value: unknown): number => list.indexOf(String(value));
const tagRank = (tag: string): number => rank(EnvironmentTagSchema.options, tag);
const levelRank = (level: string): number => rank(SafeModeLevelSchema.options, level);
const same = (a: unknown, b: unknown): boolean => canonicalJson(a ?? null) === canonicalJson(b ?? null);

/** Added or changed, never removed: what would start running here. */
const addsOrChanges = (local: unknown, incoming: unknown): boolean =>
  incoming !== null && incoming !== undefined && incoming !== '' && !same(local, incoming);

/** `startupSql`, any tunnel field (the kubeconfig never syncs) or the sign-in, added or changed. */
function runsCode(local: PortableConnection | null, incoming: PortableConnection): boolean {
  return (
    addsOrChanges(local?.startupSql, incoming.startupSql) ||
    addsOrChanges(local?.tunnel, incoming.tunnel) ||
    addsOrChanges(local?.auth, incoming.auth)
  );
}

/**
 * Whether the endpoint changed while this computer would send a credential there: a stored secret without a
 * replacement that opens under the new endpoint, a pre-connect command that outputs one, or a hop that offers this
 * computer's keys (its own key file, or agent or key sign-in, here or in the version).
 */
function endpointWithSecret(
  deps: GuardDeps,
  id: string,
  local: PortableConnection,
  incoming: PortableConnection,
  secrets: GuardInput['secrets'],
): boolean {
  const next = endpointOf(incoming);
  if (endpointOf(local) === next) return false;
  const config: ConnectionConfig | null = deps.store.connections.get(id);
  const output = config?.preConnect?.output;
  const hops = [...(config?.ssh?.hops ?? []), ...(incoming.ssh?.hops ?? [])];
  const otherCredential =
    output === 'password' ||
    output === 'credentials' ||
    hops.some((hop) => ('keyFile' in hop && hop.keyFile !== null) || offersKeys(hop));
  if (otherCredential) return true;
  // The database password counts whether it is stored or typed (`ask`): the user would type it for the new host
  // (review of #515, L4).
  const keys = new Set<string>(deps.store.secrets.keys(id));
  if (local.user !== null && deps.needsPassword(local.engine)) keys.add('dbPassword');
  // Every secret needs its own replacement: one fresh dbPassword doesn't release a kept sshPassword:0.
  return [...keys].some((key) => {
    const sealed = secrets?.[key];
    return sealed === undefined || !deps.replaces(id, key, sealed, next);
  });
}

/** A hop that offers this computer's keys: agent or key sign-in, or `auto`, which tries both. */
const offersKeys = (hop: { auth: string }): boolean => KEY_AUTH.has(hop.auth);

/** A lower tag, effective safe mode or TLS mode, SQL Server's strict encryption off, or MySQL's key retrieval on. */
function connectionLowers(
  settings: Pick<Settings, 'safety.defaultLevels'>,
  local: PortableConnection,
  incoming: PortableConnection,
): boolean {
  const level = (c: PortableConnection) => levelRank(effectiveLevel(c, settings).level);
  return (
    tagRank(incoming.environment) < tagRank(local.environment) ||
    level(incoming) < level(local) ||
    rank(TLS_MODES, incoming.ssl.mode) < rank(TLS_MODES, local.ssl.mode) ||
    (local.options['strictEncryption'] === 'true' && incoming.options['strictEncryption'] !== 'true') ||
    (local.options['allowPublicKeyRetrieval'] !== 'true' &&
      incoming.options['allowPublicKeyRetrieval'] === 'true')
  );
}

/** Whether `incoming` (a missing file is the default) loosens setting `key` from `local` (null: the default). */
function settingLowers(key: SettingKey, localValue: unknown, incomingValue: unknown): boolean {
  const defaults = defaultSettings();
  const local = (localValue ?? defaults[key]) as never;
  const incoming = (incomingValue ?? defaults[key]) as never;
  switch (key) {
    case 'safety.defaultLevels': {
      const before = local as Settings['safety.defaultLevels'];
      const after = incoming as Settings['safety.defaultLevels'];
      return EnvironmentTagSchema.options.some((tag) => levelRank(after[tag]) < levelRank(before[tag]));
    }
    case 'safety.ladder': {
      const before = local as SafetyLadder;
      const after = incoming as SafetyLadder;
      return EnvironmentTagSchema.options.some(
        (tag) =>
          RISK_CLASSES.some((risk) => rungRank(after[tag][risk]) < rungRank(before[tag][risk])) ||
          (before[tag].readOnlyByDefault && !after[tag].readOnlyByDefault),
      );
    }
    case 'safety.typedConfirmationForProduction':
    case 'updates.autoCheck':
    case 'query.confirmCloseWithTransaction':
      return local === true && incoming === false;
    case 'mcp.maxRows':
    case 'mcp.timeoutSeconds':
      return (incoming as number) > (local as number);
    case 'code.history.keepOutput':
      return rank(KEEP_OUTPUT, incoming) > rank(KEEP_OUTPUT, local);
    case 'capture.bodyKiB':
      return local === 0 && (incoming as number) > 0;
    default:
      return false;
  }
}

/** The guard the engine asks about each version from the folder (EngineDeps.guard): [] applies it. */
export function createSyncGuard(deps: GuardDeps): (input: GuardInput) => SyncHoldReason[] {
  return (input) => {
    const reasons: SyncHoldReason[] = [];
    const deleting = input.incoming === null;
    if (input.kind === 'setting') {
      if (settingLowers(input.id as SettingKey, input.local, input.incoming))
        reasons.push('lowersProtection');
    } else if (input.kind === 'connection' && !deleting) {
      const local = input.local as PortableConnection | null;
      const incoming = input.incoming as PortableConnection;
      if (runsCode(local, incoming)) reasons.push('runsCode');
      // A new connection whose hop offers this computer's keys is held too (review of #515, L5).
      if (
        local === null
          ? (incoming.ssh?.hops ?? []).some(offersKeys)
          : endpointWithSecret(deps, input.id, local, incoming, input.secrets)
      )
        reasons.push('endpointWithSecret');
      if (local !== null && connectionLowers(deps.store.settings.get(), local, incoming))
        reasons.push('lowersProtection');
    }
    // More than half of a kind here, at any count: 1 of 1 and 2 of 3 too (change 7).
    if (deleting && input.local !== null && input.deletions.count * 2 > input.deletions.of)
      reasons.push('bulkDelete');
    return reasons;
  };
}
