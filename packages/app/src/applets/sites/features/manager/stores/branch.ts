import { toSuiteError, type BranchPlan, type BranchPlanRequest, type CoreEvents } from '@suite/contracts';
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
import { manager, tryCore } from '../composables/context';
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

export const useBranchStore = defineStore('sites.manager.branch', () => {
  const open = shallowRef(false);
  const subject = shallowRef<BranchSubject | null>(null);
  const plan = shallowRef<BranchPlan | null>(null);
  const planning = shallowRef(false);
  /** Why there is no plan, or why Run failed: the core's message. */
  const problem = shallowRef<string | null>(null);
  /** Run met a plan that changed (PREVIEW_REQUIRED): the plan shown now is the new one. */
  const changed = shallowRef(false);
  const typed = shallowRef('');
  const applying = shallowRef(false);
  /** The run this window applied, and the plan it runs. */
  const run = shallowRef<RunView | null>(null);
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

  // A newer plan wins over a slower older one (the field changed while it was asked).
  let asked = 0;
  let listed = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  /** Events that came while apply was answering: the run id isn't known until it answers. */
  let early: ({ type: 'progress'; event: ProgressEvent } | { type: 'finished'; event: FinishedEvent })[] = [];

  function stopTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  }

  async function replan(): Promise<void> {
    stopTimer();
    const mine = (asked += 1);
    const wanted = request.value;
    plan.value = null;
    problem.value = null;
    planning.value = wanted !== null;
    if (wanted === null) return;
    try {
      const found = await manager().core.sites.branches.plan(wanted);
      if (mine === asked) plan.value = found;
    } catch (error) {
      if (mine === asked) problem.value = toSuiteError(error).message;
    } finally {
      if (mine === asked) planning.value = false;
    }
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
    asked += 1;
    plan.value = null;
    problem.value = null;
    planning.value = request.value !== null;
    timer = setTimeout(() => void replan(), PLAN_DELAY_MS);
  }

  function track(entry: (typeof early)[number]): void {
    const current = run.value;
    if (current === null) {
      if (applying.value) early.push(entry);
      return;
    }
    run.value =
      entry.type === 'progress' ? onProgress(current, entry.event) : onFinished(current, entry.event);
  }

  /** Applies the plan shown, by its id: what the user reviewed is what runs. */
  async function apply(): Promise<void> {
    const reviewed = plan.value;
    if (reviewed === null || !ready.value) return;
    applying.value = true;
    early = [];
    problem.value = null;
    try {
      const started = await manager().core.sites.branches.apply({
        planId: reviewed.planId,
        ...(reviewed.approval.typedText === null ? {} : { typed: typed.value }),
      });
      ran.value = reviewed;
      run.value = startRun(reviewed, started);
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

  /** Stops the running step; what was done stays (§9.1). */
  async function cancel(): Promise<void> {
    const current = run.value;
    if (current === null || current.outcome !== null) return;
    await tryCore('sites.branch.error.cancel', () =>
      manager().core.sites.branches.cancel({ runId: current.runId }),
    );
  }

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
      ctx.core.on('sites.branches.progress', (event) => track({ type: 'progress', event })),
      ctx.core.on('sites.branches.finished', (event) => track({ type: 'finished', event })),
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
