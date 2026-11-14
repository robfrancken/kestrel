import {
  IMAGE_STEPS,
  toSuiteError,
  type CoreEvents,
  type ImagePlan,
  type ImagePlanRequest,
  type ImageStep,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';

// The Run image dialog (2.73.0; review Phase 3 plan §3.5): the `sites.runImage` hand-off's plan, which reads only and
// runs nothing on arrival, then the run this window applied. Run applies the plan by its id; the core asks its approval
// (at least to confirm: an image is untrusted) in main's box. Progress arrives as sites.images.progress and .finished,
// routed to this window. Closing the dialog leaves the run going.

export type ImageStepState = 'waiting' | 'running' | 'done' | 'failed';

export interface ImageRunView {
  runId: string;
  siteId: string;
  steps: Record<ImageStep, ImageStepState>;
  outcome: 'ok' | 'failed' | 'cancelled' | null;
  /** The failed step's short reason, written by the core. */
  detail: string | null;
}

type Progress = CoreEvents['sites.images.progress'];
type Finished = CoreEvents['sites.images.finished'];

const waiting = (): Record<ImageStep, ImageStepState> =>
  Object.fromEntries(IMAGE_STEPS.map((step) => [step, 'waiting'])) as Record<ImageStep, ImageStepState>;

export const useImageRunStore = defineStore('sites.manager.imageRun', () => {
  const open = shallowRef(false);
  const request = shallowRef<ImagePlanRequest | null>(null);
  const plan = shallowRef<ImagePlan | null>(null);
  const planning = shallowRef(false);
  /** Why there is no plan, or why Run failed: the core's message. */
  const problem = shallowRef<string | null>(null);
  /** Run met a plan that changed (PREVIEW_REQUIRED): the plan shown now is the new one. */
  const changed = shallowRef(false);
  const applying = shallowRef(false);
  const run = shallowRef<ImageRunView | null>(null);
  const running = computed(() => run.value !== null && run.value.outcome === null);
  const ready = computed(
    () => plan.value !== null && run.value === null && !planning.value && !applying.value,
  );

  let asked = 0;
  /** Events that came while apply was answering: the run id isn't known until it answers. */
  let early: ({ type: 'progress'; event: Progress } | { type: 'finished'; event: Finished })[] = [];

  async function replan(): Promise<void> {
    const mine = (asked += 1);
    const wanted = request.value;
    plan.value = null;
    problem.value = null;
    planning.value = wanted !== null;
    if (wanted === null) return;
    try {
      const found = await manager().core.sites.images.plan(wanted);
      if (mine === asked) plan.value = found;
    } catch (error) {
      if (mine === asked) problem.value = toSuiteError(error).message;
    } finally {
      if (mine === asked) planning.value = false;
    }
  }

  /** Opens the dialog for the image the hand-off names, and asks for its plan. */
  function openFor(next: ImagePlanRequest): void {
    request.value = next;
    changed.value = false;
    run.value = null;
    open.value = true;
    void replan();
  }

  function track(entry: (typeof early)[number]): void {
    const current = run.value;
    if (current === null) {
      if (applying.value) early.push(entry);
      return;
    }
    if (entry.event.runId !== current.runId) return;
    if (entry.type === 'progress') {
      const { step, state, detail } = entry.event;
      run.value = {
        ...current,
        steps: { ...current.steps, [step]: state === 'skipped' ? 'done' : state },
        detail: state === 'failed' ? (detail ?? null) : current.detail,
      };
    } else run.value = { ...current, outcome: entry.event.outcome };
  }

  /** Applies the plan shown, by its id: what the user reviewed is what runs. */
  async function apply(): Promise<void> {
    const reviewed = plan.value;
    if (reviewed === null || !ready.value) return;
    applying.value = true;
    early = [];
    problem.value = null;
    try {
      const started = await manager().core.sites.images.apply({ planId: reviewed.planId });
      run.value = { ...started, steps: waiting(), outcome: null, detail: null };
      for (const entry of early) track(entry);
    } catch (error) {
      const failure = toSuiteError(error);
      if (failure.code === 'PREVIEW_REQUIRED') {
        await replan();
        changed.value = true;
      } else if (failure.code !== 'PROMPT_CANCELLED' && failure.code !== 'CANCELLED')
        problem.value = failure.message;
    } finally {
      early = [];
      applying.value = false;
    }
  }

  async function cancel(): Promise<void> {
    const current = run.value;
    if (current === null || current.outcome !== null) return;
    await tryCore('sites.image.error.cancel', () =>
      manager().core.sites.images.cancel({ runId: current.runId }),
    );
  }

  const close = (): void => void (open.value = false);

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('sites.images.progress', (event) => track({ type: 'progress', event })),
      ctx.core.on('sites.images.finished', (event) => track({ type: 'finished', event })),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    open,
    request,
    plan,
    planning,
    problem,
    changed,
    applying,
    run,
    running,
    ready,
    openFor,
    apply,
    cancel,
    close,
    listen,
  };
});
