import type { BranchPlan, BranchPlanRequest, CoreEvents } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import {
  branchSuggestions,
  canApply,
  onFinished,
  onProgress,
  planRequest,
  startRun,
  type CreateForm,
  type RunView,
} from '../composables/branch';
import { manager } from '../composables/context';
import { useAppliedRun, usePlan } from '../composables/planned-run';
import { useSitesStore } from './sites';

// The Run branch dialog (local sites design §9, §11.1; WP 13.12a): what it plans (a branch of a Project, an update of
// the branch site that runs it already, or a branch site's reset or remove), the plan the core built, and the run this
// window applied. Opening it asks for a plan, which reads only; Run applies that plan by its id, and the core asks its
// approval in main's box. Progress arrives as sites.branches.progress and .finished, routed to this window. Closing the
// dialog leaves the run going.

export type BranchSubject =
  { kind: 'create'; form: CreateForm } | { kind: 'resetDatabase' | 'remove'; siteId: string };

/** How long the ref field waits after a keystroke before it asks for a plan. */
export const PLAN_DELAY_MS = 250;

type ProgressEvent = CoreEvents['sites.branches.progress'];
type FinishedEvent = CoreEvents['sites.branches.finished'];
type Entry = { type: 'progress'; event: ProgressEvent } | { type: 'finished'; event: FinishedEvent };

export const useBranchStore = defineStore('sites.manager.branch', () => {
  const open = shallowRef(false);
  const subject = shallowRef<BranchSubject | null>(null);
  const { plan, planning, problem, ask, invalidate } = usePlan<BranchPlan>();
  /** Run met a plan that changed (PREVIEW_REQUIRED): the plan shown now is the new one. */
  const changed = shallowRef(false);
  const typed = shallowRef('');
  /** The run this window applied, and the plan it runs. */
  const applied = useAppliedRun<RunView, Entry>((current, entry) =>
    entry.type === 'progress' ? onProgress(current, entry.event) : onFinished(current, entry.event),
  );
  const { run, applying } = applied;
  const ran = shallowRef<BranchPlan | null>(null);
  /** The ref field's suggestions: the Project's branches and origin's (sites.branches.refs). */
  const suggestions = shallowRef<string[]>([]);

  const sites = useSitesStore();
  const request = computed<BranchPlanRequest | null>(() => {
    const shown = subject.value;
    if (shown === null) return null;
    return shown.kind === 'create'
      ? planRequest(shown.form, sites.sites)
      : { kind: shown.kind, siteId: shown.siteId };
  });
  const running = computed(() => run.value !== null && run.value.outcome === null);
  const ready = computed(
    () => run.value === null && !planning.value && !applying.value && canApply(plan.value, typed.value),
  );

  // A newer suggestions list wins over a slower older one.
  let listed = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  function stopTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  function replan(): Promise<void> {
    stopTimer();
    const wanted = request.value;
    return ask(wanted === null ? null : () => manager().core.sites.branches.plan(wanted));
  }

  function show(next: BranchSubject): void {
    subject.value = next;
    typed.value = '';
    changed.value = false;
    run.value = null;
    ran.value = null;
    open.value = true;
    void replan();
  }

  /**
   * Lists the Project's branches for the ref field. Suggestions only help: without them (no git, a folder that isn't a
   * repository) the field still takes any branch, and the plan says what is wrong, so a failure shows nothing.
   */
  async function suggest(projectId: string): Promise<void> {
    const mine = (listed += 1);
    suggestions.value = [];
    try {
      const refs = await manager().core.sites.branches.refs({ projectId });
      if (mine === listed) suggestions.value = branchSuggestions(refs);
    } catch {
      // The field works without suggestions.
    }
  }

  function openCreate(form: CreateForm): void {
    show({ kind: 'create', form });
    void suggest(form.projectId);
  }
  const openSite = (kind: 'resetDatabase' | 'remove', siteId: string): void => show({ kind, siteId });

  /** The ref field or the database choice changed: the plan is asked again, after a pause for typing. */
  function edit(patch: Partial<Pick<CreateForm, 'text' | 'database'>>): void {
    const shown = subject.value;
    if (shown?.kind !== 'create' || run.value !== null) return;
    subject.value = { kind: 'create', form: { ...shown.form, ...patch } };
    changed.value = false;
    if (patch.text === undefined) {
      void replan();
      return;
    }
    stopTimer();
    invalidate();
    plan.value = null;
    problem.value = null;
    planning.value = request.value !== null;
    timer = setTimeout(() => void replan(), PLAN_DELAY_MS);
  }

  /** Applies the plan shown, by its id: what the user reviewed is what runs. */
  async function apply(): Promise<void> {
    const reviewed = plan.value;
    if (reviewed === null || !ready.value) return;
    await applied.apply(
      { problem, changed },
      async () => {
        const started = await manager().core.sites.branches.apply({
          planId: reviewed.planId,
          ...(reviewed.approval.typedText === null ? {} : { typed: typed.value }),
        });
        ran.value = reviewed;
        return startRun(reviewed, started);
      },
      replan,
    );
  }

  /** Stops the running step; what was done stays (§9.1). */
  const cancel = (): Promise<void> =>
    applied.cancel('sites.branch.error.cancel', (runId) => manager().core.sites.branches.cancel({ runId }));

  function close(): void {
    stopTimer();
    open.value = false;
  }

  /** Shows the dialog again for the run this window applied. */
  function reopen(): void {
    if (subject.value !== null) open.value = true;
  }

  function listen(ctx: FeatureContext): () => void {
    const offs = [
      ctx.core.on('sites.branches.progress', (event) => applied.track({ type: 'progress', event })),
      ctx.core.on('sites.branches.finished', (event) => applied.track({ type: 'finished', event })),
    ];
    return () => {
      stopTimer();
      for (const off of offs) off();
    };
  }

  return {
    open,
    subject,
    plan,
    planning,
    problem,
    changed,
    typed,
    applying,
    run,
    ran,
    suggestions,
    request,
    running,
    ready,
    openCreate,
    openSite,
    edit,
    replan,
    apply,
    cancel,
    close,
    reopen,
    listen,
  };
});
