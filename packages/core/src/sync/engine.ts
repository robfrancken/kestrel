import { createHash } from 'node:crypto';

import {
  suiteError,
  STARTUP_SQL_MAX_LENGTH,
  SYNC_CHANGES_MAX,
  type ConnectionDraft,
  type SettingKey,
  type SyncEntityKind,
  type SyncHoldReason,
  type SyncSide,
} from '@suite/contracts';

import type { EventBus, Logger } from '../services';
import type { AppStore, SyncEntityRecord, SyncItemRecord } from '../store/types';
import { canonicalJson } from '../util/canonical';
import { decide, type Base, type Decision, type Side } from './decide';
import { ADAPTERS, adapterOf, type AdapterContext, type EntityAdapter } from './entities';
import { SyncHold, type SealedSecrets } from './entities/types';
import { entityPath, SYNC_FORMAT_VERSION, type SyncEnvelope } from './format';
import type { Transport } from './transport';

// One sync run (WP 5.20 plan §3.5–§3.6): the folder's entities against this computer's, each decided from the base
// both last agreed on. Imports apply first, in dependency order, each moving its base at once; exports are written
// after, and their bases move only once written, so a run stopped in between exports again next time. What the
// folder can't show (a missing kind folder, a file that didn't read) is never taken for a deletion (change 7). Holds
// and secrets (PR 5) come in through `guard`, `secretsMac` and `sealSecrets`; without them nothing is held, no MAC is
// hashed, and an export carries the folder's sealed block over while the endpoint is unchanged. The handlers' cleanup
// (PR 6) comes in through `onEndpointChanged` and `onDeleted`.

/** What `guard` is asked about one version from the folder (PR 5). */
export interface GuardInput {
  kind: SyncEntityKind;
  id: string;
  /** This computer's portable data, null when it has none. */
  local: unknown;
  /** The folder's portable data, null for a deletion. */
  incoming: unknown;
  /** The folder version's sealed secrets block, null without one. */
  secrets: SealedSecrets | null;
  /** How many of this kind the run would delete here, of how many this computer has: small kinds count too. */
  deletions: { count: number; of: number };
}

export interface EngineDeps {
  store: AppStore;
  events: Pick<EventBus, 'broadcast'>;
  machine: { id: string; label: string };
  now(): Date;
  logger: Pick<Logger, 'warn'>;
  /** The kinds of the scopes configured; a run neither reads nor writes any other. Default: every kind. */
  kinds?: ReadonlySet<SyncEntityKind>;
  /** The `options` keys each engine's driver declares as files. */
  fileOptions: (engine: string) => ReadonlySet<string>;
  /** connections.save's checks (runtime/runnable.ts). */
  validateConnection: (draft: ConnectionDraft) => void;
  /**
   * PR 5: the MAC of an entity's secrets (crypto.ts secretsMac), part of its hash; null without the key. `envelope` is
   * the folder's version, null for this computer's.
   */
  secretsMac?(kind: SyncEntityKind, id: string, envelope: SyncEnvelope | null): string | null;
  /** PR 5: why the folder's version of an entity must wait for the user here; [] applies it. */
  guard?(input: GuardInput): SyncHoldReason[];
  /**
   * PR 5: the sealed block an export carries. `carried` is the folder's, kept while the endpoint is unchanged, so a
   * computer without the key never drops other computers' blocks. Without the hook, `carried` is written.
   */
  sealSecrets?(
    kind: SyncEntityKind,
    id: string,
    local: unknown,
    carried: SealedSecrets | null,
  ): SealedSecrets | null;
  /**
   * PR 5: stores the secrets of a connection's sealed block that open (secrets.ts importSecrets); it never deletes one.
   */
  importSecrets?: AdapterContext['importSecrets'];
  /** PR 6: a synced version changed a connection's endpoint (connections.save's forgetEndpoint). */
  onEndpointChanged?: (id: string) => void;
  /** PR 6: a synced deletion removed an entity here (the delete handler's cleanup: close, forgetEndpoint, links). */
  onDeleted?: (kind: SyncEntityKind, id: string) => void | Promise<void>;
}

export interface RunReport {
  imported: number;
  exported: number;
  held: number;
  conflicts: number;
  skipped: number;
  /** Exports whose file couldn't be written or removed (counted in `skipped` too); they export again next run. */
  unwritten: number;
  /** The manifest's version, for the pin (plan §3.2.2). */
  manifestVersion: number;
}

/** An entity's hash: its portable data and its secrets' MAC, never a plain hash of a secret (change 1). */
export const entityHash = (data: unknown, mac: string | null): string =>
  createHash('sha256')
    .update(canonicalJson({ data, secrets: mac }))
    .digest('base64url');

const keyOf = (kind: SyncEntityKind, id: string): string => `${kind}/${id}`;
const itemId = (kind: SyncEntityKind, id: string, type: SyncItemRecord['type']): string =>
  `${type}.${kind}.${id}`;

/** One version kept for the review list: what to re-apply if the user picks it. */
interface KeptVersion {
  data: unknown;
  hash: string | null;
  modifiedAt: string;
  machine: string;
  /** The folder's whole envelope for a remote version, so applying it keeps its sealed secrets; null for a local one. */
  envelope: SyncEnvelope | null;
}

/** The engine's JSON in a review item (`SyncItemRecord.data`). */
export interface ItemData {
  name: string;
  reasons: SyncHoldReason[];
  local: SyncSide | null;
  remote: SyncSide | null;
  changes: { field: string; local: string | null; remote: string | null }[];
  /** A conflict's losing version (Use the other version), or the held version (Apply). */
  other: KeptVersion & { side: 'local' | 'remote' };
  /**
   * `conflict`: a hold Use the other version made from a conflict's loser. The folder holds this computer's winning
   * version, the base, so it is never taken for "the folder went back to the base" (review of #515, item 1).
   */
  origin?: 'conflict';
}

/** The leaves of a value as `path → text`, for the review list's field changes. */
function leaves(value: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (value !== null && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) leaves(child, prefix ? `${prefix}.${key}` : key, out);
  else if (value !== undefined)
    out.set(prefix || 'value', typeof value === 'string' ? value : JSON.stringify(value));
  return out;
}

/** Fields that change what a connection runs, reaches or allows: listed first, so the cap never hides one. */
const SECURITY_FIELDS = [
  'startupSql',
  'tunnel',
  'auth',
  'host',
  'port',
  'user',
  'ssh',
  'ssl.mode',
  'environment',
  'safeMode',
];
const isSecurityField = (field: string): boolean =>
  SECURITY_FIELDS.some((name) => field === name || field.startsWith(`${name}.`));

/**
 * What differs between two versions, field by field, as text: security fields first, then by name; values capped so
 * a long one still shows whole SQL.
 */
export function fieldChanges(local: unknown, remote: unknown): ItemData['changes'] {
  const a = leaves(local);
  const b = leaves(remote);
  const cap = (text: string | undefined): string | null =>
    text === undefined ? null : text.slice(0, STARTUP_SQL_MAX_LENGTH);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((field) => a.get(field) !== b.get(field))
    .sort((x, y) => Number(isSecurityField(y)) - Number(isSecurityField(x)) || (x < y ? -1 : x > y ? 1 : 0))
    .slice(0, SYNC_CHANGES_MAX)
    .map((field) => ({ field, local: cap(a.get(field)), remote: cap(b.get(field)) }));
}

interface Entity {
  adapter: EntityAdapter<unknown>;
  kind: SyncEntityKind;
  id: string;
  base: SyncEntityRecord | null;
  local: unknown;
  localSide: Side | null;
  remote: SyncEnvelope | null;
  remoteData: unknown;
  remoteSide: Side | null;
  decision: Decision;
}

type ContextDeps = Pick<
  EngineDeps,
  | 'store'
  | 'now'
  | 'fileOptions'
  | 'validateConnection'
  | 'onEndpointChanged'
  | 'onDeleted'
  | 'logger'
  | 'guard'
  | 'importSecrets'
>;

const contextOf = (deps: ContextDeps): AdapterContext => ({
  store: deps.store,
  fileOptions: deps.fileOptions,
  validateConnection: deps.validateConnection,
  now: () => deps.now().toISOString(),
  ...(deps.onEndpointChanged ? { onEndpointChanged: deps.onEndpointChanged } : {}),
  ...(deps.importSecrets ? { importSecrets: deps.importSecrets } : {}),
});

/** The delete handler's cleanup after a synced removal; a failure is logged, the removal stands. */
async function deleted(deps: ContextDeps, kind: SyncEntityKind, id: string): Promise<void> {
  try {
    await deps.onDeleted?.(kind, id);
  } catch (cause) {
    deps.logger.warn("A synced deletion's cleanup failed", { kind, id, reason: String(cause) });
  }
}

export async function runSync(
  deps: EngineDeps,
  transport: Transport,
  signal?: AbortSignal,
): Promise<RunReport> {
  const { store } = deps;
  const snapshot = await transport.read(signal);
  const now = deps.now();
  const nowIso = now.toISOString();
  const ctx = contextOf(deps);
  const report: RunReport = {
    imported: 0,
    exported: 0,
    held: 0,
    conflicts: 0,
    skipped: snapshot.skipped,
    unwritten: 0,
    manifestVersion: snapshot.manifest.version,
  };
  const bases = new Map(store.sync.entities.all().map((base) => [keyOf(base.kind, base.id), base]));
  const items = new Map(store.sync.items.list().map((item) => [item.id, item]));
  /** Items recorded by this run: a conflict the held-version check already listed isn't listed twice. */
  const rememberedNow = new Set<string>();
  const entities: Entity[] = [];
  /** How many of each kind this computer has, for the guard's deletion count. */
  const localCounts = new Map<SyncEntityKind, number>();

  for (const adapter of ADAPTERS) {
    const { kind } = adapter;
    if (deps.kinds && !deps.kinds.has(kind)) continue;
    const local = adapter.list(ctx);
    localCounts.set(kind, local.size);
    const ids = new Set<string>([...local.keys()]);
    for (const key of [...snapshot.entries.keys(), ...bases.keys()])
      if (key.startsWith(`${kind}/`)) ids.add(key.slice(kind.length + 1));
    for (const id of ids) {
      if (entityPath(kind, id) === null) {
        report.skipped++;
        continue;
      }
      const key = keyOf(kind, id);
      const base = bases.get(key) ?? null;
      // What the folder can't show this run is never a deletion: a kind folder a cloud client hasn't brought down yet,
      // or a file that didn't read (change 7).
      if (snapshot.missingKinds.has(kind) && base !== null) continue;
      const envelope = snapshot.entries.get(key) ?? null;
      if (envelope === null && snapshot.present.has(key)) continue;
      let remoteData: unknown = null;
      if (envelope !== null) {
        try {
          remoteData = adapter.parse(id, envelope.data);
        } catch {
          report.skipped++;
          continue;
        }
      }
      const localData = local.has(id) ? local.get(id) : null;
      const localHash = local.has(id)
        ? entityHash(localData, deps.secretsMac?.(kind, id, null) ?? null)
        : null;
      const localChanged = base === null ? localHash !== null : localHash !== base.baseHash;
      // A local change's time is when a run first saw it.
      if (localChanged && base !== null && base.localChangedAt === null) {
        base.localChangedAt = nowIso;
        store.sync.entities.set(base);
      }
      const localSide: Side | null =
        localHash === null
          ? null
          : {
              hash: localHash,
              modifiedAt: localChanged ? (base?.localChangedAt ?? nowIso) : (base?.baseModifiedAt ?? nowIso),
              machine: deps.machine.id,
            };
      const remoteSide: Side | null =
        envelope === null
          ? null
          : {
              hash: entityHash(remoteData, deps.secretsMac?.(kind, id, envelope) ?? null),
              modifiedAt: envelope.modifiedAt,
              machine: envelope.by.machine,
            };
      // The folder's version the user chose to keep this computer's over is not offered again.
      const ignored = remoteSide !== null && base?.ignoredHash === remoteSide.hash;
      const decisionBase: Base | null =
        base === null || base.baseHash === null
          ? null
          : { hash: base.baseHash, modifiedAt: base.baseModifiedAt ?? '', ours: base.baseOurs };
      const decision: Decision = ignored
        ? { action: localChanged ? 'export' : 'none' }
        : decide(decisionBase, localSide, remoteSide, now);
      entities.push({
        adapter,
        kind,
        id,
        base,
        local: localData,
        localSide,
        remote: envelope,
        remoteData,
        remoteSide,
        decision,
      });
    }
  }

  /** A side for the review list: its time and machine, or, where the entity had a base, its deletion. */
  const sideOf = (entity: Entity, side: Side | null, label: string): SyncSide | null =>
    side !== null
      ? { modifiedAt: side.modifiedAt, machine: label, deleted: false }
      : entity.base !== null
        ? { modifiedAt: nowIso, machine: label, deleted: true }
        : null;
  const remember = (
    entity: Entity,
    type: SyncItemRecord['type'],
    other: 'local' | 'remote',
    reasons: SyncHoldReason[],
  ): void => {
    const data = other === 'local' ? entity.local : entity.remoteData;
    const side = other === 'local' ? entity.localSide : entity.remoteSide;
    const named = entity.remoteData ?? entity.local;
    const record: ItemData = {
      name: named === null ? entity.id : entity.adapter.name(entity.id, named),
      reasons,
      local: sideOf(entity, entity.localSide, deps.machine.label),
      remote: sideOf(entity, entity.remoteSide, entity.remote?.by.label ?? ''),
      changes: fieldChanges(entity.local, entity.remoteData),
      other: {
        side: other,
        data,
        hash: side?.hash ?? null,
        modifiedAt: side?.modifiedAt ?? nowIso,
        machine: other === 'local' ? deps.machine.label : (entity.remote?.by.label ?? ''),
        envelope: other === 'remote' ? entity.remote : null,
      },
    };
    const id = itemId(entity.kind, entity.id, type);
    rememberedNow.add(id);
    const item: SyncItemRecord = {
      id,
      type,
      kind: entity.kind,
      entityId: entity.id,
      data: JSON.stringify(record),
      at: nowIso,
    };
    items.set(id, item);
    store.sync.items.add(item);
    if (type === 'conflict') report.conflicts++;
    else report.held++;
  };
  const moveBase = (entity: Entity, side: Side | null, modifiedAt: string, ours: boolean): void => {
    if (side === null) store.sync.entities.delete(entity.kind, entity.id);
    else
      store.sync.entities.set({
        kind: entity.kind,
        id: entity.id,
        baseHash: side.hash,
        baseModifiedAt: modifiedAt,
        baseOurs: ours,
        localChangedAt: null,
        ignoredHash: null,
      });
  };

  // A held version that a local edit then overtook is a conflict this computer won (the plan's L236 note).
  for (const entity of entities) {
    const held = items.get(itemId(entity.kind, entity.id, 'held'));
    if (!held) continue;
    // A held new entity has neither: that is no local edit (review of #508 item 1).
    const localChanged = (entity.localSide?.hash ?? null) !== (entity.base?.baseHash ?? null);
    if (localChanged) {
      store.sync.items.remove([held.id]);
      items.delete(held.id);
      if (entity.remoteSide !== null) {
        remember(entity, 'conflict', 'remote', []);
        entity.decision = { action: 'conflict', winner: 'local' };
      }
    } else if (
      entity.decision.action === 'import' ||
      entity.decision.action === 'conflict' ||
      // The folder's version went back to the base both agreed on: nothing is waiting any more (review of #508).
      ((entity.remoteSide?.hash ?? null) === (entity.base?.baseHash ?? null) &&
        (JSON.parse(held.data) as ItemData).origin !== 'conflict')
    ) {
      // Still waiting for the user: the folder's version stays held, re-evaluated below with the newest one.
      store.sync.items.remove([held.id]);
      items.delete(held.id);
    }
  }

  // Imports: upserts in dependency order, then deletions with the containers last.
  const imports = entities.filter(
    (e) =>
      e.decision.action === 'import' || (e.decision.action === 'conflict' && e.decision.winner === 'remote'),
  );
  const containers = new Set<SyncEntityKind>(['group', 'savedQueryFolder']);
  const ordered = [
    ...imports.filter((e) => e.remote !== null),
    ...imports.filter((e) => e.remote === null && !containers.has(e.kind)),
    ...imports.filter((e) => e.remote === null && containers.has(e.kind)),
  ];
  // Every deletion of a kind is counted before any applies, so the guard can hold a whole batch.
  const deleting = new Map<SyncEntityKind, number>();
  for (const entity of ordered)
    if (entity.remote === null) deleting.set(entity.kind, (deleting.get(entity.kind) ?? 0) + 1);
  const changedSettings = new Set<string>();
  for (const entity of ordered) {
    const secrets = entity.remote?.secrets ?? null;
    const reasons =
      deps.guard?.({
        kind: entity.kind,
        id: entity.id,
        local: entity.local,
        incoming: entity.remoteData,
        secrets,
        deletions: { count: deleting.get(entity.kind) ?? 0, of: localCounts.get(entity.kind) ?? 0 },
      }) ?? [];
    if (reasons.length > 0) {
      remember(entity, 'held', 'remote', reasons);
      continue;
    }
    try {
      if (entity.remote === null) entity.adapter.remove(ctx, entity.id);
      else await entity.adapter.apply(ctx, entity.id, entity.remoteData, secrets);
    } catch (cause) {
      if (cause instanceof SyncHold) {
        remember(entity, 'held', 'remote', cause.reasons);
        continue;
      }
      report.skipped++;
      deps.logger.warn('A synced version was not applied', {
        kind: entity.kind,
        id: entity.id,
        reason: String(cause),
      });
      continue;
    }
    if (entity.remote === null) await deleted(deps, entity.kind, entity.id);
    report.imported++;
    if (entity.kind === 'setting') changedSettings.add(entity.id);
    if (entity.kind === 'snippet') changedSettings.add('snippets.library');
    if (entity.decision.action === 'conflict') remember(entity, 'conflict', 'local', []);
    moveBase(entity, entity.remoteSide, entity.remote?.modifiedAt ?? nowIso, false);
  }
  if (changedSettings.size > 0)
    deps.events.broadcast('settings.changed', {
      settings: store.settings.get(),
      keys: [...changedSettings] as SettingKey[],
    });

  // Both sides agree: the base moves, nothing is written.
  for (const entity of entities.filter((e) => e.decision.action === 'agree'))
    moveBase(entity, entity.remoteSide, entity.remote?.modifiedAt ?? nowIso, false);

  signal?.throwIfAborted();

  // Exports: written, then published; each base moves once its file is.
  const exporting = entities.filter(
    (e) =>
      e.decision.action === 'export' || (e.decision.action === 'conflict' && e.decision.winner === 'local'),
  );
  const envelopes: SyncEnvelope[] = [];
  const removals: { kind: SyncEntityKind; id: string }[] = [];
  for (const entity of exporting) {
    if (
      entity.decision.action === 'conflict' &&
      !rememberedNow.has(itemId(entity.kind, entity.id, 'conflict'))
    )
      remember(entity, 'conflict', 'remote', []);
    if (entity.localSide === null) {
      removals.push({ kind: entity.kind, id: entity.id });
      continue;
    }
    const folderSecrets = entity.remote?.secrets ?? null;
    const carried =
      folderSecrets !== null && entity.adapter.keepsSecrets?.(entity.local, entity.remoteData) === true
        ? folderSecrets
        : null;
    const secrets = deps.sealSecrets
      ? deps.sealSecrets(entity.kind, entity.id, entity.local, carried)
      : carried;
    envelopes.push({
      version: SYNC_FORMAT_VERSION,
      kind: entity.kind,
      id: entity.id,
      // A version written again over a late cloud overwrite is stamped now, so it reads as the newer one.
      modifiedAt: entity.decision.action === 'conflict' ? nowIso : entity.localSide.modifiedAt,
      by: { machine: deps.machine.id, label: deps.machine.label },
      data: entity.local,
      ...(secrets === null ? {} : { secrets }),
    });
  }
  const { failed } = await transport.write(envelopes, removals, signal);
  await transport.publish(signal);
  // A file that didn't write keeps its base, so the next run exports it again.
  const unwritten = new Set(failed.map((f) => keyOf(f.kind, f.id)));
  for (const failure of failed) {
    report.skipped++;
    report.unwritten++;
    deps.logger.warn('A sync file was not written', { ...failure });
  }
  for (const entity of exporting) {
    if (unwritten.has(keyOf(entity.kind, entity.id))) continue;
    const written = envelopes.find((e) => e.kind === entity.kind && e.id === entity.id);
    moveBase(entity, entity.localSide, written?.modifiedAt ?? nowIso, true);
    report.exported++;
  }
  return report;
}

/**
 * The user's answer to review items (sync.resolve): for a conflict, `remote` re-applies the other version as a new
 * local edit (exported next run) and `local` dismisses it; for a hold, `remote` applies the held version here and
 * `local` keeps this computer's, so the held version isn't offered again.
 */
export async function resolveItems(
  deps: ContextDeps,
  itemIds: readonly string[],
  keep: 'local' | 'remote',
): Promise<void> {
  const { store } = deps;
  const all = new Map(store.sync.items.list().map((item) => [item.id, item]));
  const unknown = itemIds.find((id) => !all.has(id));
  if (unknown !== undefined) throw suiteError('NOT_FOUND', 'That sync item is no longer in the list');
  const ctx = contextOf(deps);
  for (const id of itemIds) {
    const item = all.get(id)!;
    const { other } = JSON.parse(item.data) as ItemData;
    const adapter = adapterOf(item.kind);
    const base = store.sync.entities.get(item.kind, item.entityId);
    if (keep === 'remote' && item.type === 'conflict' && other.side === 'remote' && deps.guard) {
      // The other version is the folder's: it is guarded as an import would be, and held instead of applied.
      const local = adapter.list(ctx).get(item.entityId) ?? null;
      const incoming = other.hash === null ? null : adapter.parse(item.entityId, other.data);
      const reasons = deps.guard({
        kind: item.kind,
        id: item.entityId,
        local,
        incoming,
        secrets: other.envelope?.secrets ?? null,
        deletions: { count: incoming === null ? 1 : 0, of: adapter.list(ctx).size },
      });
      if (reasons.length > 0) {
        const record = JSON.parse(item.data) as ItemData;
        const heldId = itemId(item.kind, item.entityId, 'held');
        store.sync.items.remove([id]);
        store.sync.items.add({
          ...item,
          id: heldId,
          type: 'held',
          data: JSON.stringify({ ...record, reasons, origin: 'conflict' }),
          at: deps.now().toISOString(),
        });
        continue;
      }
    }
    if (keep === 'remote') {
      if (other.hash === null) {
        adapter.remove(ctx, item.entityId);
        await deleted(deps, item.kind, item.entityId);
      } else
        await adapter.apply(
          ctx,
          item.entityId,
          adapter.parse(item.entityId, other.data),
          other.envelope?.secrets ?? null,
        );
      if (item.type === 'held' && other.hash !== null)
        store.sync.entities.set({
          kind: item.kind,
          id: item.entityId,
          baseHash: other.hash,
          baseModifiedAt: other.modifiedAt,
          baseOurs: false,
          localChangedAt: null,
          ignoredHash: null,
        });
      else if (base) store.sync.entities.set({ ...base, localChangedAt: deps.now().toISOString() });
    } else if (item.type === 'held') {
      store.sync.entities.set({
        ...(base ?? {
          kind: item.kind,
          id: item.entityId,
          baseHash: null,
          baseModifiedAt: null,
          baseOurs: false,
          localChangedAt: null,
        }),
        ignoredHash: other.hash,
      });
    }
    store.sync.items.remove([id]);
  }
}
