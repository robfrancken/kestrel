import {
  IMAGE_STEPS,
  type CoreEvents,
  type ImagePlan,
  type ImagePlanRequest,
  type ImageStep,
  type Site,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager } from '../composables/context';
import { useAppliedRun, usePlan } from '../composables/planned-run';

// The Run image dialog (2.73.0; review Phase 3 plan §3.5): the `sites.runImage` hand-off's plan, which reads only and
// runs nothing on arrival, then the run this window applied. Run applies the plan by its id; the core asks its approval
// (at least to confirm: an image is untrusted) in main's box. Progress arrives as sites.images.progress and .finished,
// routed to this window. Closing the dialog leaves the run going.

/** An image site's run log, beside its other logs (the review of #880). */
export const IMAGE_RUN_LOG = 'image-run';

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

type Entry = { type: 'progress'; event: Progress } | { type: 'finished'; event: Finished };

/** An event of this run, folded into what the dialog shows. */
function fold(current: ImageRunView, entry: Entry): ImageRunView {
  if (entry.event.runId !== current.runId) return current;
  if (entry.type === 'finished') return { ...current, outcome: entry.event.outcome };
  const { step, state, detail } = entry.event;
  return {
    ...current,
    steps: { ...current.steps, [step]: state === 'skipped' ? 'done' : state },
    detail: state === 'failed' ? (detail ?? null) : current.detail,
  };
}

export const useImageRunStore = defineStore('sites.manager.imageRun', () => {
  const open = shallowRef(false);
  const request = shallowRef<ImagePlanRequest | null>(null);
  const { plan, planning, problem, ask } = usePlan<ImagePlan>();
  /** Run met a plan that changed (PREVIEW_REQUIRED): the plan shown now is the new one. */
  const changed = shallowRef(false);
  const applied = useAppliedRun<ImageRunView, Entry>(fold);
  const { run, applying } = applied;
  const running = computed(() => run.value !== null && run.value.outcome === null);
  const ready = computed(
    () => plan.value !== null && run.value === null && !planning.value && !applying.value,
  );

  function replan(): Promise<void> {
    const wanted = request.value;
    return ask(wanted === null ? null : () => manager().core.sites.images.plan(wanted));
  }

  /** Opens the dialog for the image the hand-off names, and asks for its plan. */
  function openFor(next: ImagePlanRequest): void {
    request.value = next;
    changed.value = false;
    run.value = null;
    open.value = true;
    void replan();
  }

  /** Applies the plan shown, by its id: what the user reviewed is what runs. */
  async function apply(): Promise<void> {
    const reviewed = plan.value;
    if (reviewed === null || !ready.value) return;
    await applied.apply(
      { problem, changed },
      async () => ({
        ...(await manager().core.sites.images.apply({ planId: reviewed.planId })),
        steps: waiting(),
        outcome: null,
        detail: null,
      }),
      replan,
    );
  }

  const cancel = (): Promise<void> =>
    applied.cancel('sites.image.error.cancel', (runId) => manager().core.sites.images.cancel({ runId }));

  /** Run again (the review of #880): the image site's own image, planned anew and approved as its first run was. */
  function runAgain(site: Site): void {
    if (site.image === null || site.projectId === null) return;
    openFor({ projectId: site.projectId, reference: site.image.reference, digest: site.image.digest });
  }

  const close = (): void => void (open.value = false);

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('sites.images.progress', (event) => applied.track({ type: 'progress', event })),
      ctx.core.on('sites.images.finished', (event) => applied.track({ type: 'finished', event })),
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
    runAgain,
    apply,
    cancel,
    close,
    listen,
  };
});
