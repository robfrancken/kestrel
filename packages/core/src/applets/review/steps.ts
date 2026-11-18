import {
  pullCheckboxes,
  uniqueStepId,
  type ChecklistChoice,
  type ExtraStep,
  type ReviewChecklist,
} from '@suite/contracts';

import type { ReviewSessionRow, ReviewStepRow } from '#core/store/types';

// A session's steps as the store keeps them (review design §3.3, review Phase 2 plan §3.6): the checklist's first, then
// the pull request's own checkboxes, then the tester's extra steps. Ids are unique within a session: the checklist's
// own, `pr-<slug>` for a checkbox and `added-<slug>` for the tester's, so a result follows its step's title.

export const toSteps = (checklist: ReviewChecklist): ReviewStepRow[] =>
  checklist.steps.map((step) => ({ ...step, addedByTester: false, extra: false }));

/** The pull request's checkboxes (pullCheckboxes) as steps, with ids not in `taken` (which is updated). */
export function checkboxSteps(body: string, taken: Set<string>): ReviewStepRow[] {
  return pullCheckboxes(body).map((title) => ({
    id: uniqueStepId(`pr ${title}`, taken),
    title,
    detail: null,
    paths: [],
    addedByTester: false,
    extra: false,
    fromPullRequest: true,
  }));
}

/**
 * The tester's extra steps, after the others: ids `added-<slug>`, so a step's result follows its title. A suggestion
 * the tester added (review Phase 3 plan §3.2.4) keeps its detail and is marked `suggested`.
 */
export function withExtraSteps(
  steps: readonly ReviewStepRow[],
  extras: readonly ExtraStep[],
): ReviewStepRow[] {
  const own = steps.filter((step) => !step.extra);
  const taken = new Set(own.map((step) => step.id));
  return [
    ...own,
    ...extras.map((extra): ReviewStepRow => {
      const title = typeof extra === 'string' ? extra : extra.title;
      return {
        id: uniqueStepId(`added ${title}`, taken),
        title,
        detail: typeof extra === 'string' ? null : extra.detail,
        paths: [],
        addedByTester: true,
        extra: true,
        ...(typeof extra === 'string' ? {} : { suggested: true }),
      };
    }),
  ];
}

/** The tester's steps of a session as review.sessions.update takes them, so Update carries a suggestion whole. */
export const extraStepsOf = (steps: readonly ReviewStepRow[]): ExtraStep[] =>
  steps
    .filter((step) => step.extra)
    .map((step) =>
      step.suggested ? { title: step.title, detail: step.detail, suggested: true as const } : step.title,
    );

/** The checklist a session started with, so Update reads it again from the base (RV4). */
export function choiceOf(row: Pick<ReviewSessionRow, 'checklist' | 'steps'>): ChecklistChoice {
  const { kind, id, name } = row.checklist;
  if (kind === 'file' && id !== null) return { kind: 'file', id };
  if (kind === 'adhoc')
    return {
      kind: 'adhoc',
      name,
      steps: row.steps.filter((step) => step.addedByTester && !step.extra).map((step) => step.title),
    };
  return { kind: 'builtIn' };
}
