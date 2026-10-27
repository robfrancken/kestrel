import type { Site, SiteCheck, SiteCheckAction } from '@suite/contracts';
import { until } from '@vueuse/core';

import { useHealthStore } from '../stores/health';
import { useManagedStore } from '../stores/managed';
import { useSitesStore } from '../stores/sites';
import { runtimeKey } from './runtimes';

// Simple mode's Start (local sites Phase 3 plan §3.6): the ladder's actions in order (install PHP or Node, Composer's
// install, the packages, the .env), each behind its usual approval, then the site's own start. Simple mode never
// weakens an approval: a declined or failed step stops the walk, and the sentence then says what is left.

export const PREPARE_ORDER = [
  'installPhp',
  'installNode',
  'composerInstall',
  'packagesInstall',
  'prepareEnv',
] as const;
type PrepareAction = (typeof PREPARE_ORDER)[number];

/** The ladder's next step Start takes before it starts, or null when there is none left. */
export function nextPrepareStep(
  checks: readonly SiteCheck[],
): { check: SiteCheck; action: PrepareAction } | null {
  for (const action of PREPARE_ORDER) {
    const check = checks.find(
      (each) => (each.state === 'problem' || each.state === 'warning') && each.action === action,
    );
    if (check !== undefined) return { check, action };
  }
  return null;
}

const STEP_MS = 10 * 60_000;
/** How long a confirmed install takes to show its first progress; past it, the confirmation was cancelled. */
const CONFIRMED_MS = 5_000;
const LIVE = new Set(['starting', 'running', 'restarting']);

/** True once `read` is, false after `ms`. */
const whenTrue = (read: () => boolean, ms = STEP_MS): Promise<boolean> =>
  until(read).toBe(true, { timeout: ms });

/** One step: an install through the runtimes' confirmation, else the rung's fix, waiting for its task to end well. */
async function runStep(site: Site, step: { check: SiteCheck; action: SiteCheckAction }): Promise<boolean> {
  const install = step.check.values['install'];
  if ((step.action === 'installPhp' || step.action === 'installNode') && typeof install === 'string') {
    const managed = useManagedStore();
    const kind = step.action === 'installPhp' ? 'php' : 'node';
    const before = managed.finished;
    const key = runtimeKey({ kind, version: install });
    // Its confirmation only, not the runtimes panel over the view. Cancelling it ends the walk, as its failing does.
    await managed.ask(kind, install, false);
    await whenTrue(() => managed.asking === null);
    const began = await whenTrue(
      () => managed.finished !== before || managed.progress.has(key) || managed.failed.has(key),
      CONFIRMED_MS,
    );
    if (!began) return false;
    await whenTrue(() => managed.finished !== before);
    return !managed.failed.has(key);
  }
  const managed = useManagedStore();
  const installed = managed.finished;
  const result = await useHealthStore().fix(site.id, step.action);
  if (result === undefined) return false;
  // A managed install the core started itself: the walk goes on once it has ended.
  if (result.installId !== undefined) return whenTrue(() => managed.finished !== installed);
  if (result.process === null) return true;
  const process = result.process;
  const sites = useSitesStore();
  const runtime = () => sites.byId(site.id)?.runtime.processes[process];
  if (!(await whenTrue(() => !LIVE.has(runtime()?.state ?? 'stopped')))) return false;
  return (runtime()?.exitCode ?? 0) === 0;
}

/** Start in simple mode: each pending step in order, then the site. False when a step stopped the walk. */
export async function prepareAndStart(site: Site): Promise<boolean> {
  const health = useHealthStore();
  for (let round = 0; round < PREPARE_ORDER.length; round += 1) {
    await health.load(site.id);
    const step = nextPrepareStep(health.checks);
    if (step === null) break;
    if (!(await runStep(site, step))) {
      await health.load(site.id);
      return false;
    }
  }
  return useSitesStore().start(site.id);
}
