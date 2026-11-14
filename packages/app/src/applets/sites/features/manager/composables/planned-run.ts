import { toSuiteError } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import { tryCore } from './context';

// What the Run branch and Run image dialogs share (local sites design §9; review Phase 3 plan §3.5): a plan asked for
// again as its request changes, the newest answer winning, and the apply of the plan the user reviewed.

/** A dialog's plan: the newest request's answer wins, and a refusal is its problem, in the core's words. */
export function usePlan<P>() {
  const plan = shallowRef<P | null>(null);
  const planning = shallowRef(false);
  /** Why there is no plan, or why Run failed: the core's message. */
  const problem = shallowRef<string | null>(null);
  let asked = 0;
  /** Drops any answer on its way: a newer request comes. */
  const invalidate = (): number => (asked += 1);
  async function ask(load: (() => Promise<P>) | null): Promise<void> {
    const mine = invalidate();
    plan.value = null;
    problem.value = null;
    planning.value = load !== null;
    if (load === null) return;
    try {
      const found = await load();
      if (mine === asked) plan.value = found;
    } catch (error) {
      if (mine === asked) problem.value = toSuiteError(error).message;
    } finally {
      if (mine === asked) planning.value = false;
    }
  }
  return { plan, planning, problem, ask, invalidate };
}

/**
 * Applies the plan the user reviewed (`start` applies it by its id and records the run). A plan that changed since
 * (PREVIEW_REQUIRED) is asked for again and marked `changed`; a declined prompt or a cancel says nothing; anything else
 * is the problem.
 */
export async function applyReviewed(
  state: { applying: ShallowRef<boolean>; problem: ShallowRef<string | null>; changed: ShallowRef<boolean> },
  start: () => Promise<void>,
  replan: () => Promise<void>,
): Promise<void> {
  state.applying.value = true;
  state.problem.value = null;
  try {
    await start();
  } catch (error) {
    const failure = toSuiteError(error);
    if (failure.code === 'PREVIEW_REQUIRED') {
      await replan();
      state.changed.value = true;
    } else if (failure.code !== 'PROMPT_CANCELLED' && failure.code !== 'CANCELLED')
      state.problem.value = failure.message;
  } finally {
    state.applying.value = false;
  }
}

/**
 * The run this window applied: events that come while apply answers wait until its id is known, then fold into it
 * (`fold`); Cancel stops it while it runs.
 */
export function useAppliedRun<R extends { runId: string; outcome: unknown }, E>(
  fold: (run: R, event: E) => R,
) {
  const run = shallowRef<R | null>(null);
  const applying = shallowRef(false);
  let early: E[] = [];

  function track(event: E): void {
    // ShallowRef's value reads as any while R is open: it is R or null.
    const current = run.value as R | null;
    if (current === null) {
      if (applying.value) early.push(event);
      return;
    }
    run.value = fold(current, event);
  }

  /** Applies the plan the user reviewed: `start` applies it and answers the run. */
  async function apply(
    state: { problem: ShallowRef<string | null>; changed: ShallowRef<boolean> },
    start: () => Promise<R>,
    replan: () => Promise<void>,
  ): Promise<void> {
    early = [];
    await applyReviewed(
      { applying, ...state },
      async () => {
        run.value = await start();
        for (const event of early) track(event);
      },
      replan,
    );
    early = [];
  }

  /** Stops the running step; what was done stays. */
  async function cancel(failedKey: string, call: (runId: string) => Promise<unknown>): Promise<void> {
    // ShallowRef's value reads as any while R is open: it is R or null.
    const current = run.value as R | null;
    if (current === null || current.outcome !== null) return;
    await tryCore(failedKey, () => call(current.runId));
  }

  return { run, applying, track, apply, cancel };
}
