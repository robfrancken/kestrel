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
import { entityPath, SYNC_FORMAT_VERSION, type SyncEnvelope } from './format';
import type { Transport } from './transport';

// One sync run (WP 5.20 plan §3.5–§3.6): the folder's entities against this computer's, each decided from the base
// both last agreed on. Imports apply first, in dependency order, each moving its base at once; exports are written
// after, and their bases move only once written, so a run stopped in between exports again next time. What the
// folder can't show (a missing kind folder, a file that didn't read) is never taken for a deletion (change 7). Holds
// and secrets (PR 5) come in through `guard` and `secretsMac`; without them nothing is held and no MAC is hashed.

export interface EngineDeps {
  store: AppStore;
  events: Pick<EventBus, 'broadcast'>;
  machine: { id: string; label: string };
  now(): Date;
  logger: Pick<Logger, 'warn'>;
  /** The `options` keys each engine's driver declares as files. */
  fileOptions: (engine: string) => ReadonlySet<string>;
  /** connections.save's checks (runtime/runnable.ts). */
  validateConnection: (draft: ConnectionDraft) => void;
  /** PR 5: the MAC of an entity's secrets (crypto.ts secretsMac), part of its hash; null without the key. */
  secretsMac?(kind: SyncEntityKind, id: string, envelope: SyncEnvelope | null): string | null;
  /** PR 5: why the folder's version of an entity must wait for the user here; [] applies it. */
  guard?(kind: SyncEntityKind, id: string, local: unknown, incoming: unknown): SyncHoldReason[];
}

export interface RunReport {
  imported: number;
  exported: number;
  held: number;
  conflicts: number;
  skipped: number;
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
}

/** The leaves of a value as `path → text`, for the review list's field changes. */
function leaves(value: unknown, prefix = '', out = new Map<string, string>()): Map<string, string> {
  if (value !== null && typeof value === 'object')
    for (const [key, child] of Object.entries(value)) leaves(child, prefix ? `${prefix}.${key}` : key, out);
  else if (value !== undefined)
    out.set(prefix || 'value', typeof value === 'string' ? value : JSON.stringify(value));
  return out;
}

/** What differs between two versions, field by field, as text: values capped so a long one still shows whole SQL. */
function fieldChanges(local: unknown, remote: unknown): ItemData['changes'] {
  const a = leaves(local);
  const b = leaves(remote);
  const cap = (text: string | undefined): string | null =>
    text === undefined ? null : text.slice(0, STARTUP_SQL_MAX_LENGTH);
  return [...new Set([...a.keys(), ...b.keys()])]
    .filter((field) => a.get(field) !== b.get(field))
    .sort()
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

export async function runSync(
  deps: EngineDeps,
  transport: Transport,
  signal?: AbortSignal,
): Promise<RunReport> {
  const { store } = deps;
  const snapshot = await transport.read(signal);
  const now = deps.now();
  const nowIso = now.toISOString();
  const ctx: AdapterContext = {
    store,
    fileOptions: deps.fileOptions,
    validateConnection: deps.validateConnection,
    now: () => deps.now().toISOString(),
  };
  const report: RunReport = {
    imported: 0,
    exported: 0,
    held: 0,
    conflicts: 0,
    skipped: snapshot.skipped,
    manifestVersion: snapshot.manifest.version,
  };
  const bases = new Map(store.sync.entities.all().map((base) => [keyOf(base.kind, base.id), base]));
  const items = new Map(store.sync.items.list().map((item) => [item.id, item]));
  /** Items recorded by this run: a conflict the held-version check already listed isn't listed twice. */
  const rememberedNow = new Set<string>();
  const entities: Entity[] = [];

  for (const adapter of ADAPTERS) {
    const { kind } = adapter;
    const local = adapter.list(ctx);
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
    const localChanged = entity.localSide?.hash !== (entity.base?.baseHash ?? null);
    if (localChanged) {
      store.sync.items.remove([held.id]);
      items.delete(held.id);
      if (entity.remoteSide !== null) {
        remember(entity, 'conflict', 'remote', []);
        entity.decision = { action: 'conflict', winner: 'local' };
      }
    } else if (entity.decision.action === 'import' || entity.decision.action === 'conflict') {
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
  const changedSettings = new Set<string>();
  for (const entity of ordered) {
    const reasons = deps.guard?.(entity.kind, entity.id, entity.local, entity.remoteData) ?? [];
    if (reasons.length > 0) {
      remember(entity, 'held', 'remote', reasons);
      continue;
    }
    try {
      if (entity.remote === null) entity.adapter.remove(ctx, entity.id);
      else entity.adapter.apply(ctx, entity.id, entity.remoteData);
    } catch (cause) {
      report.skipped++;
      deps.logger.warn('A synced version was not applied', {
        kind: entity.kind,
        id: entity.id,
        reason: String(cause),
      });
      continue;
    }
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
    if (entity.localSide === null) removals.push({ kind: entity.kind, id: entity.id });
    else
      envelopes.push({
        version: SYNC_FORMAT_VERSION,
        kind: entity.kind,
        id: entity.id,
        // A version written again over a late cloud overwrite is stamped now, so it reads as the newer one.
        modifiedAt: entity.decision.action === 'conflict' ? nowIso : entity.localSide.modifiedAt,
        by: { machine: deps.machine.id, label: deps.machine.label },
        data: entity.local,
      });
  }
  await transport.write(envelopes, removals, signal);
  await transport.publish(signal);
  for (const entity of exporting) {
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
export function resolveItems(
  deps: Pick<EngineDeps, 'store' | 'now' | 'fileOptions' | 'validateConnection'>,
  itemIds: readonly string[],
  keep: 'local' | 'remote',
): void {
  const { store } = deps;
  const all = new Map(store.sync.items.list().map((item) => [item.id, item]));
  const unknown = itemIds.find((id) => !all.has(id));
  if (unknown !== undefined) throw suiteError('NOT_FOUND', 'That sync item is no longer in the list');
  const ctx: AdapterContext = {
    store,
    fileOptions: deps.fileOptions,
    validateConnection: deps.validateConnection,
    now: () => deps.now().toISOString(),
  };
  for (const id of itemIds) {
    const item = all.get(id)!;
    const { other } = JSON.parse(item.data) as ItemData;
    const adapter = adapterOf(item.kind);
    const base = store.sync.entities.get(item.kind, item.entityId);
    if (keep === 'remote') {
      if (other.hash === null) adapter.remove(ctx, item.entityId);
      else adapter.apply(ctx, item.entityId, adapter.parse(item.entityId, other.data));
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
