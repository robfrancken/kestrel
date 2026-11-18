import { createHash, randomBytes, randomUUID } from 'node:crypto';

import {
  isSuiteError,
  PREVIEW_TTL_MS,
  SNAPSHOTS_LIST_MAX,
  suiteError,
  type PreviewRequiredData,
  type RiskClass,
  type Snapshot,
  type SnapshotAction,
  type SnapshotPlan,
} from '@suite/contracts';

import { runtimeInternals } from '#core/runtime/internals';
import { onLifecycle } from '#core/runtime/lifecycle';
import type { CoreServices, JobHandle, OriginPort } from '#core/services';
import type { SnapshotRow } from '#core/store/types';
import { canonicalJson } from '#core/util/canonical';
import { createPlan, removePlan, restorePlan, type BuildContext, type Built } from './engines';
import { clonePlan } from './masking/clone';
import { newSecrets, type CloneSecrets } from './masking/sql';
import { isStagingRecord, removeStagingPlan } from './masking/staging';
import { PENDING_MS, sweepSnapshots } from './sweep';
import { refusal, requireLocal } from './targets';

// The snapshot service (capture and snapshot design §9–§12, WP 13.19a): one store, one cap and one sweep for every
// restorable snapshot. Each action is one plan: snapshots.plan returns every statement and tool run, the target, its
// environment and the gate's confirmation, and keeps the plan once, for PREVIEW_TTL_MS, at most MAX_PLANS of them.
// snapshots.apply takes it (a second apply finds nothing), builds it again and refuses PREVIEW_REQUIRED when its hash
// changed (the confirmation token is left out of the hash: it is new each time); then the safety gate with the plan's
// token on origin `restore`, the preview, and requireApproval, and the work runs as a `snapshot` job.

/** Plans kept at once; the oldest goes first. */
const MAX_PLANS = 64;
const GIB = 1024 ** 3;
const SWEEP_EVERY_MS = 60 * 60 * 1000;
/** What a crash's leftover reads in the list (review of #364): a copy to remove through the normal remove plan. */
const LEFTOVER_LABEL = 'Left by an interrupted snapshot';
/** And one an interrupted clone left (WP 13.19c): its staging database, on the target's local server. */
const STAGING_LABEL = 'Left by an interrupted clone: unmasked data, remove it';

interface Kept {
  action: SnapshotAction;
  newId: string;
  hash: string;
  at: number;
  /** A clone's salt and shift (WP 13.19c): in core memory with its plan only, gone with it. */
  secrets?: CloneSecrets;
}

export interface SnapshotsService {
  list(filter: { connectionId?: string; siteId?: string }): Snapshot[];
  plan(action: SnapshotAction, origin: OriginPort, signal?: AbortSignal): Promise<SnapshotPlan>;
  apply(
    params: { planId: string; confirmationToken?: string },
    origin: OriginPort,
    signal?: AbortSignal,
  ): Promise<{ jobId: string }>;
  /**
   * An approval-free runner for another applet's own database steps (WP 13.19d; coordinator decision, review of #392):
   * `action` planned with the id its caller chose, so the caller's plan can show these steps and find them the same
   * when it runs; the run happens outside the job manager, gated with the token the caller passes. It never calls
   * registerPreview or requireApproval: the caller must, with its own plan showing these steps, as `sites`' branch
   * plans do (their apply registers the plan as the preview and asks the ladder, at the typed rung when a database is
   * replaced).
   */
  prepare(
    action: SnapshotAction,
    options: { newId: string; made: SnapshotRow['origin']; siteId: string | null },
    requester: OriginPort,
    signal: AbortSignal,
  ): Promise<Prepared>;
  /** §16.3: a restorable snapshot taken for another applet (`sites`' seeded ones), outside the job manager. */
  restorable(
    target: { connectionId: string; database: string },
    made: SnapshotRow['origin'],
    requester: OriginPort,
    signal: AbortSignal,
    confirmationToken?: string,
  ): Promise<Snapshot>;
  sweep(): Promise<void>;
}

/** An action planned for another applet's own steps (SnapshotsService.prepare). */
export interface Prepared {
  /** The plan as the caller shows it; its confirmation's token is new each time it is prepared. */
  plan: Omit<SnapshotPlan, 'planId'>;
  /**
   * Runs it, gated with `confirmationToken`: PREVIEW_REQUIRED when the gate asks and no valid token comes. The snapshot
   * a create made, else null.
   */
  run(confirmationToken: string | undefined): Promise<Snapshot | null>;
}

/** A record as the renderer sees it: never its file's path or its server database's name. */
const toSnapshot = (row: SnapshotRow): Snapshot => ({
  id: row.id,
  kind: row.kind,
  engine: row.engine,
  connectionId: row.connectionId,
  database: row.database,
  method: row.method,
  label: row.label,
  origin: row.origin,
  siteId: row.siteId,
  bytes: row.bytes,
  createdAt: row.createdAt,
});

/** A template copy still being made, or left by a crash: it has no size yet. */
const pending = (row: SnapshotRow): boolean => row.method === 'template' && row.bytes === null;

const previewRequired = (reason: PreviewRequiredData['reason'], riskClass: RiskClass, target: string) =>
  suiteError('PREVIEW_REQUIRED', 'The plan changed or expired since it was made: plan it again', {
    data: { riskClass, target, reason } satisfies PreviewRequiredData,
  });

/**
 * What the plan's hash binds: the plan as shown, without its confirmation's token, which is new each time, and without
 * its size estimate, which any write between plan and apply changes (review of #364).
 */
const hashOf = (plan: Omit<SnapshotPlan, 'planId'>): string =>
  createHash('sha256')
    .update(
      canonicalJson({
        ...plan,
        estimateBytes: null,
        confirmation: plan.confirmation && { ...plan.confirmation, token: '' },
      }),
    )
    .digest('hex');

/**
 * §11: a snapshot that would pass `snapshots.maxGiB` is refused, naming the largest ones. Rows snapshots (WP 13.19b)
 * count too, with their 256 MB cap as the estimate.
 */
export function requireRoom(store: CoreServices['store'], estimate: number | null): void {
  const maxGiB = store.settings.get()['snapshots.maxGiB'];
  const rows = store.snapshots.list();
  const used = rows.reduce((total, row) => total + (row.bytes ?? 0), 0);
  if (used + (estimate ?? 0) <= maxGiB * GIB) return;
  const largest = [...rows]
    .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0))
    .slice(0, 3)
    .map((row) => `${row.label ?? row.database} (${Math.round((row.bytes ?? 0) / 1024 ** 2)} MB)`);
  throw refusal(
    'storageFull',
    `This snapshot would pass the ${maxGiB} GiB snapshots may take`,
    largest.length > 0 ? `Remove some first: the largest are ${largest.join(', ')}.` : undefined,
  );
}

const services = new WeakMap<CoreServices, SnapshotsService>();

export function snapshotsOf(core: CoreServices): SnapshotsService {
  const existing = services.get(core);
  if (existing) return existing;
  const { store, safety, events } = core;
  const plans = new Map<string, Kept>();

  const remember = (planId: string, kept: Kept): void => {
    plans.set(planId, kept);
    for (const [id] of plans) {
      if (plans.size <= MAX_PLANS) break;
      plans.delete(id);
    }
  };

  /** Snapshots being made now: the sweep leaves their files alone. */
  const inFlight = new Set<string>();

  /**
   * One a crash left, listed and removable, so the user decides (review of #364): a template copy pending past
   * PENDING_MS; a clone's staging database as soon as no clone of this core runs it (WP 13.19c), since it holds
   * unmasked data until it is removed.
   */
  const leftover = (row: SnapshotRow, now: number): boolean =>
    pending(row) &&
    (isStagingRecord(row) ? !inFlight.has(row.id) : now - Date.parse(row.createdAt) > PENDING_MS);

  const context = (
    origin: OriginPort,
    signal: AbortSignal | undefined,
    newId: string,
    made: SnapshotRow['origin'],
    label: string | null,
    secrets?: CloneSecrets,
    siteId: string | null = null,
  ): BuildContext => ({
    services: core,
    origin,
    ...(signal === undefined ? {} : { signal }),
    newId,
    made,
    label,
    siteId,
    ...(secrets === undefined ? {} : { secrets }),
    busy: (id) => inFlight.has(id),
    created: (row) => {
      store.snapshots.put(row);
      return Promise.resolve();
    },
    removed: (row) => {
      store.snapshots.remove(row.id);
      return Promise.resolve();
    },
    retired: (row) => {
      store.snapshots.remove(row.id);
      events.broadcast('snapshots.changed', { snapshotId: row.id, reason: 'removed' });
    },
    invalidate: (connectionId) => runtimeInternals(core).invalidate(connectionId),
  });

  function snapshotOf(snapshotId: string): SnapshotRow {
    const found = store.snapshots.get(snapshotId);
    // A rows snapshot (WP 13.19b) is {brand}'s own, for a diff: never restored or removed through a plan.
    if (found === null || found.kind === 'rows' || (pending(found) && !leftover(found, Date.now())))
      throw suiteError('NOT_FOUND', 'That snapshot no longer exists');
    return found;
  }

  function build(ctx: BuildContext, action: SnapshotAction): Promise<Built> {
    switch (action.action) {
      case 'create':
        return createPlan(ctx, action);
      case 'restore': {
        const row = snapshotOf(action.snapshotId);
        if (isStagingRecord(row))
          throw suiteError(
            'INVALID_INPUT',
            'What an interrupted clone left holds unmasked data: it can only be removed',
          );
        return restorePlan(ctx, action, row);
      }
      case 'remove': {
        const row = snapshotOf(action.snapshotId);
        return isStagingRecord(row)
          ? Promise.resolve(removeStagingPlan(ctx, action, row))
          : removePlan(ctx, action, row);
      }
      case 'clone':
        return clonePlan(ctx, action);
    }
  }

  async function planned(
    ctx: BuildContext,
    action: SnapshotAction,
  ): Promise<{ built: Built; plan: Omit<SnapshotPlan, 'planId'> }> {
    const built = await build(ctx, action);
    if (action.action === 'create') requireRoom(store, built.plan.estimateBytes);
    const confirmation =
      built.gate === null ? null : safety.confirmationFor({ ...built.gate, origin: 'restore' });
    return { built, plan: { ...built.plan, confirmation } };
  }

  /** The gate on origin `restore`, with the plan's token: one that is missing or expired is a plan to make again. */
  async function gated(built: Built, confirmationToken: string | undefined): Promise<void> {
    if (built.gate === null) return;
    const refused = () => previewRequired('expired', built.approval.riskClass, built.approval.target);
    const allowed = await safety
      .check({
        ...built.gate,
        origin: 'restore',
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      })
      .catch((error: unknown) => {
        throw isSuiteError(error) && error.code === 'CONFIRMATION_INVALID' ? refused() : error;
      });
    if ('status' in allowed) throw refused();
  }

  /** A built plan run for another applet, outside the job manager: gated, then run, then every window told. */
  async function outside(
    built: Built,
    newId: string,
    signal: AbortSignal,
    confirmationToken: string | undefined,
  ): Promise<Snapshot | null> {
    // Retiring a template copy is a DROP the gate may ask to confirm: the caller's plan carries the token then.
    await gated(built, confirmationToken);
    const job: JobHandle = { jobId: `snapshot-${newId}`, signal, progress: () => undefined };
    inFlight.add(newId);
    let changed: Awaited<ReturnType<Built['run']>>;
    try {
      changed = await built.run(job);
    } finally {
      inFlight.delete(newId);
      await core.connections.closeSession(built.connectionId, `job:${job.jobId}`).catch(() => undefined);
    }
    if (changed === null) return null;
    events.broadcast('snapshots.changed', changed);
    return changed.reason === 'created' ? toSnapshot(snapshotOf(changed.snapshotId)) : null;
  }

  const service: SnapshotsService = {
    list(filter) {
      const now = Date.now();
      return store.snapshots
        .list()
        .filter(
          (row) =>
            row.kind !== 'rows' &&
            (!pending(row) || leftover(row, now)) &&
            (filter.connectionId === undefined || row.connectionId === filter.connectionId) &&
            (filter.siteId === undefined || row.siteId === filter.siteId),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
        .slice(0, SNAPSHOTS_LIST_MAX)
        .map((row) =>
          toSnapshot(
            pending(row)
              ? { ...row, label: row.label ?? (isStagingRecord(row) ? STAGING_LABEL : LEFTOVER_LABEL) }
              : row,
          ),
        );
    },

    async plan(action, origin, signal) {
      const newId = randomUUID();
      const label = action.action === 'create' ? (action.label ?? null) : null;
      const secrets = action.action === 'clone' ? newSecrets() : undefined;
      const { plan } = await planned(context(origin, signal, newId, 'user', label, secrets), action);
      const planId = `snap_plan_${randomBytes(12).toString('hex')}`;
      remember(planId, {
        action: structuredClone(action),
        newId,
        hash: hashOf(plan),
        at: Date.now(),
        ...(secrets === undefined ? {} : { secrets }),
      });
      return { planId, ...plan };
    },

    async apply({ planId, confirmationToken }, origin, signal) {
      const kept = plans.get(planId);
      // One-shot: a plan is taken by its first apply, whatever happens next.
      plans.delete(planId);
      if (kept === undefined) throw previewRequired('missing', 'write', planId);
      if (Date.now() - kept.at > PREVIEW_TTL_MS) throw previewRequired('expired', 'write', planId);
      const label = kept.action.action === 'create' ? (kept.action.label ?? null) : null;
      const { built, plan } = await planned(
        context(origin, signal, kept.newId, 'user', label, kept.secrets),
        kept.action,
      );
      const { riskClass, target, summary, atLeast, context: approvalContext } = built.approval;
      if (hashOf(plan) !== kept.hash) throw previewRequired('mismatch', riskClass, target);
      await gated(built, confirmationToken);
      const { protection } = runtimeInternals(core);
      protection.registerPreview({ applet: 'database', riskClass, target, payloadHash: kept.hash, summary });
      await protection.requireApproval(
        {
          applet: 'database',
          riskClass,
          target,
          context: approvalContext,
          previewHash: kept.hash,
          summary,
          ...(atLeast === undefined ? {} : { atLeast }),
        },
        origin,
        signal,
      );
      inFlight.add(kept.newId);
      const info = core.jobs.start(
        'snapshot',
        { connectionId: built.connectionId, title: summary, origin },
        async (job) => {
          try {
            const changed = await built.run(job);
            if (changed !== null) events.broadcast('snapshots.changed', changed);
            return { summary };
          } finally {
            inFlight.delete(kept.newId);
          }
        },
      );
      return { jobId: info.jobId };
    },

    async prepare(action, { newId, made, siteId }, requester, signal) {
      const secrets = action.action === 'clone' ? newSecrets() : undefined;
      const ctx = context(requester, signal, newId, made, null, secrets, siteId);
      const { built, plan } = await planned(ctx, action);
      return { plan, run: (confirmationToken) => outside(built, newId, signal, confirmationToken) };
    },

    async restorable(target, made, requester, signal, confirmationToken) {
      requireLocal(core, target.connectionId);
      const newId = randomUUID();
      const { built } = await planned(context(requester, signal, newId, made, null), {
        action: 'create',
        ...target,
      });
      return (await outside(built, newId, signal, confirmationToken))!;
    },

    sweep: () => sweepSnapshots(core, inFlight),
  };
  services.set(core, service);
  return service;
}

/** Core start (§11): the sweep now, then every hour while the core runs. */
export function startSnapshots(core: CoreServices): void {
  const service = snapshotsOf(core);
  const sweep = () => void service.sweep().catch(() => core.logger.warn('The snapshot sweep failed', {}));
  sweep();
  const timer = setInterval(sweep, SWEEP_EVERY_MS);
  timer.unref?.();
  onLifecycle(core, { close: () => clearInterval(timer) });
}
