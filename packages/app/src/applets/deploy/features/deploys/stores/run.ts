import type { DeployRun, DeployRunSummary, DeployStep } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { deploys, tryCore } from '../composables/context';
import { appendLog, EMPTY_RUN_LOG, type RunLog } from '../composables/log';
import { canCancelQuietly, isFinal, stepName } from '../composables/view';
import { useDeployUiStore } from './ui';

// The run on screen (deploy applet design §4.1 "Run tab"): deploy.runs.get (which re-attaches a detached run), its log
// from the server, then its step and output events (routed to this window by deploy.runs.watch) and deploy.run.changed.
// Output that arrives while the log is read is already in it: requests and events share one ordered channel, so a line
// sent after the last read's answer arrives after it. On several Servers (deploy Phase 2 plan §3.7) the step list and
// the log are the migrate Server's; the other Servers' step events move their legs, which are read again with the run.

const LOG_CHUNKS_MAX = 64;
/** How often at most a run on several Servers is read again while its legs move. */
const LEGS_REFRESH_MS = 500;

export const useRunStore = defineStore('deploy.run', () => {
  const deployId = shallowRef<string | null>(null);
  const run = shallowRef<DeployRun | null>(null);
  const log = shallowRef<RunLog>(EMPTY_RUN_LOG);
  /** The log has been read from the server: output events append from here. */
  const following = shallowRef(false);
  /** Polite, for step changes only (§4.3 "Accessibility"). */
  const announcement = shallowRef('');
  /** deploy.approve refused the plan as changed or expired (PREVIEW_REQUIRED): Refresh plan takes its place. */
  const stalePlan = shallowRef(false);
  const busy = shallowRef(false);
  let legsTimer: ReturnType<typeof setTimeout> | null = null;

  const current = (id: string): boolean => deployId.value === id;

  async function load(id: string): Promise<void> {
    const found = await tryCore('deploy.error.loadRun', () =>
      deploys().core.deploy.runs.get({ deployId: id }),
    );
    if (!current(id)) return;
    if (found) run.value = found;
    // A run the core doesn't know (a saved window's, pruned since): back to its environment.
    else if (run.value === null) useDeployUiStore().closeRun();
  }

  async function readLog(id: string): Promise<void> {
    const { core } = deploys();
    let offset = 0;
    for (let chunk = 0; chunk < LOG_CHUNKS_MAX; chunk += 1) {
      const page = await core.deploy.runs.log({ deployId: id, offset }).catch(() => null);
      if (page === null || !current(id)) break;
      log.value = appendLog(log.value, page.text);
      if (page.complete || page.text === '' || page.nextOffset <= offset) break;
      offset = page.nextOffset;
    }
    if (current(id)) following.value = true;
  }

  /** Shows a run: the window watches it until it shows another. */
  async function show(id: string): Promise<void> {
    if (current(id)) return;
    hide();
    deployId.value = id;
    const { core } = deploys();
    await core.deploy.runs.watch({ deployId: id }).catch(() => undefined);
    await load(id);
    if (current(id)) await readLog(id);
  }

  function refreshLegs(id: string): void {
    if (legsTimer !== null) return;
    legsTimer = setTimeout(() => {
      legsTimer = null;
      if (current(id)) void load(id);
    }, LEGS_REFRESH_MS);
  }

  function hide(): void {
    if (legsTimer !== null) clearTimeout(legsTimer);
    legsTimer = null;
    const id = deployId.value;
    if (id !== null)
      void deploys()
        .core.deploy.runs.unwatch({ deployId: id })
        .catch(() => undefined);
    deployId.value = null;
    run.value = null;
    log.value = EMPTY_RUN_LOG;
    following.value = false;
    announcement.value = '';
    stalePlan.value = false;
  }

  /** Tries the server again (a detached run): runs.get re-attaches. */
  async function retry(): Promise<void> {
    const id = deployId.value;
    if (id !== null) await load(id);
  }

  function onStep(step: DeployStep): void {
    const shown = run.value;
    if (shown === null) return;
    const steps = shown.steps.some((s) => s.id === step.id)
      ? shown.steps.map((s) => (s.id === step.id ? step : s))
      : [...shown.steps, step];
    run.value = { ...shown, steps };
    if (step.state === 'pending') return;
    const { i18n } = deploys();
    const name = stepName(step.id);
    announcement.value = i18n.t('deploy.run.announce', {
      step: i18n.t(`deploy.step.${name.key}`, { n: name.n ?? 0 }),
      state: i18n.t(`deploy.stepState.${step.state}`),
    });
  }

  /** The summary moved on: a new state brings a plan, a failed tail or an error, so the whole run is read again. */
  function onChanged(summary: DeployRunSummary): void {
    const shown = run.value;
    if (shown === null || shown.deployId !== summary.deployId) return;
    const moved = shown.state !== summary.state;
    run.value = { ...shown, ...summary };
    if (moved) {
      stalePlan.value = false;
      void load(summary.deployId);
    }
  }

  /**
   * Approves the plan on screen (its hash): the shared ladder dialog asks; then activation runs. `overrideReason`: why
   * the deploy goes past an unmet required release gate (WP 15.8). When the core finds one unmet only now, it refuses
   * and the run is read again, so the plan asks for the reason.
   */
  async function approve(overrideReason?: string): Promise<void> {
    const shown = run.value;
    const plan = shown?.plan;
    if (!shown || !plan || busy.value) return;
    busy.value = true;
    await tryCore(
      'deploy.error.approve',
      () =>
        deploys().core.deploy.approve({
          deployId: shown.deployId,
          planHash: plan.hash,
          ...(overrideReason === undefined ? {} : { overrideReason }),
        }),
      (error) => {
        if (error.code === 'INVALID_INPUT' && error.data?.['reason'] === 'overrideReasonRequired')
          void load(shown.deployId);
        if (error.code !== 'PREVIEW_REQUIRED') return false;
        stalePlan.value = true;
        return true;
      },
    );
    busy.value = false;
  }

  async function refreshPlan(): Promise<void> {
    const shown = run.value;
    if (!shown || busy.value) return;
    busy.value = true;
    const plan = await tryCore('deploy.error.refreshPlan', () =>
      deploys().core.deploy.refreshPlan({ deployId: shown.deployId }),
    );
    busy.value = false;
    if (plan && run.value?.deployId === shown.deployId) {
      run.value = { ...run.value, plan };
      stalePlan.value = false;
    }
  }

  /** Cancels a running stage (asking first while `migrate` runs), or discards a plan waiting for approval. */
  async function cancel(): Promise<void> {
    const shown = run.value;
    if (!shown || isFinal(shown.state)) return;
    const ctx = deploys();
    if (
      !canCancelQuietly(shown.steps) &&
      !(await ctx.dialogs.confirm({
        title: ctx.i18n.t('deploy.cancel.title'),
        message: ctx.i18n.t('deploy.cancel.migrating'),
        confirmLabel: ctx.i18n.t('deploy.cancel.confirm'),
        destructive: true,
      }))
    )
      return;
    await tryCore('deploy.error.cancel', () => ctx.core.deploy.cancel({ deployId: shown.deployId }));
  }

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('deploy.run.output', ({ deployId: id, text, serverId }) => {
        if (current(id) && serverId === undefined && following.value) log.value = appendLog(log.value, text);
      }),
      ctx.core.on('deploy.run.step', ({ deployId: id, step, serverId }) => {
        if (!current(id)) return;
        if (serverId === undefined) onStep(step);
        if ((run.value?.servers.length ?? 0) > 0) refreshLegs(id);
      }),
      ctx.core.on('deploy.run.changed', ({ run: summary }) => onChanged(summary)),
    ];
    return () => {
      for (const off of offs) off();
      hide();
    };
  }

  return {
    deployId,
    run,
    log,
    following,
    announcement,
    stalePlan,
    busy,
    show,
    hide,
    retry,
    approve,
    refreshPlan,
    cancel,
    listen,
  };
});
