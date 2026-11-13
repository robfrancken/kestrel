import type { Site, Snapshot, SnapshotAction, SnapshotPlan } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';

// A branch site's Snapshots (capture and snapshot design §10.1, §16.5 item 3, WP 13.19d): the snapshots of its own
// database, the seeded one Reset to clean state restores among them, kept current by snapshots.changed. Restore and
// Remove go through the core's plan first, shown whole; Confirm applies that plan by its id with the gate's token, then
// the ladder asks. A plan that changed since (PREVIEW_REQUIRED) is shown again as it is now. A restore goes only into
// the branch's own database, never another.

export type SnapshotChoice = 'restore' | 'remove';

export interface SnapshotDialog {
  snapshot: Snapshot;
  action: SnapshotChoice;
  plan: SnapshotPlan;
  /** The core's plan changed since the user saw it: this is the plan as it is now. */
  changed: boolean;
}

/** The branch database a site's snapshots restore into, or null without one a snapshot can reach. */
export function branchTarget(site: Site): { connectionId: string; database: string } | null {
  const db = site.branch?.database;
  return db && db.connectionId !== null ? { connectionId: db.connectionId, database: db.name } : null;
}

/** The snapshots of the branch's own database, newest first. */
export const ofDatabase = (snapshots: readonly Snapshot[], site: Site): Snapshot[] => {
  const target = branchTarget(site);
  return target === null
    ? []
    : snapshots.filter(
        (snapshot) => snapshot.connectionId === target.connectionId && snapshot.database === target.database,
      );
};

export const useSiteSnapshotsStore = defineStore('sites.manager.snapshots', () => {
  const site = shallowRef<Site | null>(null);
  const snapshots = shallowRef<Snapshot[]>([]);
  const loaded = shallowRef(false);
  const dialog = shallowRef<SnapshotDialog | null>(null);
  const busy = shallowRef(false);

  async function load(shown: Site): Promise<void> {
    if (site.value?.id !== shown.id) {
      snapshots.value = [];
      loaded.value = false;
    }
    site.value = shown;
    const target = branchTarget(shown);
    if (target === null) {
      loaded.value = true;
      return;
    }
    const found = await tryCore('sites.snapshots.error.list', () =>
      manager().core.snapshots.list({ connectionId: target.connectionId }),
    );
    if (found === undefined || site.value.id !== shown.id) return;
    snapshots.value = ofDatabase(found, shown);
    loaded.value = true;
  }

  function actionOf(snapshot: Snapshot, choice: SnapshotChoice, shown: Site): SnapshotAction | null {
    if (choice === 'remove') return { action: 'remove', snapshotId: snapshot.id };
    const into = branchTarget(shown);
    return into === null ? null : { action: 'restore', snapshotId: snapshot.id, into };
  }

  /**
   * The core's plan; a snapshot it can't reach any more (its connection deleted, or no longer local) says so plainly,
   * and the list follows (review of #392, B3).
   */
  const planOf = (action: SnapshotAction) =>
    tryCore(
      'sites.snapshots.error.plan',
      () => manager().core.snapshots.plan(action),
      (error) => {
        const reason = (error.data as { reason?: unknown } | undefined)?.reason;
        if (error.code !== 'NOT_FOUND' && reason !== 'targetNotLocal') return false;
        const ctx = manager();
        // One line: it already says why, and the list follows (UI-14).
        ctx.toasts.show({ kind: 'warning', title: ctx.i18n.t('sites.snapshots.error.unreachable') });
        if (site.value !== null) void load(site.value);
        return true;
      },
    );

  /** Restore… or Remove…: the core's plan first, shown whole; nothing changes yet. */
  async function ask(snapshot: Snapshot, choice: SnapshotChoice): Promise<void> {
    const shown = site.value;
    const action = shown === null ? null : actionOf(snapshot, choice, shown);
    if (action === null || busy.value) return;
    const plan = await planOf(action);
    if (plan !== undefined) dialog.value = { snapshot, action: choice, plan, changed: false };
  }

  /** Applies the plan on screen by its id and the gate's token; a plan that changed is shown again instead. */
  async function confirm(): Promise<void> {
    const shown = dialog.value;
    if (shown === null || busy.value) return;
    busy.value = true;
    let changed = false;
    try {
      const { planId, confirmation } = shown.plan;
      const started = await tryCore(
        shown.action === 'restore' ? 'sites.snapshots.error.restore' : 'sites.snapshots.error.remove',
        () =>
          manager().core.snapshots.apply({
            planId,
            ...(confirmation === null ? {} : { confirmationToken: confirmation.token }),
          }),
        (error) => {
          changed = error.code === 'PREVIEW_REQUIRED';
          return changed;
        },
      );
      if (changed) {
        const again = site.value === null ? null : actionOf(shown.snapshot, shown.action, site.value);
        const plan = again === null ? undefined : await planOf(again);
        dialog.value = plan === undefined ? null : { ...shown, plan, changed: true };
        return;
      }
      if (started !== undefined) dialog.value = null;
    } finally {
      busy.value = false;
    }
  }

  function close(): void {
    dialog.value = null;
  }

  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('snapshots.changed', () => {
      if (site.value !== null && loaded.value) void load(site.value);
    });
  }

  return { site, snapshots, loaded, dialog, busy, load, ask, confirm, close, listen };
});
