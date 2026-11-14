import { z } from 'zod';

import { REVIEW_LIMITS, StepTitleSchema } from './checklists';

// Review Phase 3 plan §3.2.4 (WP 5.16, 2.71.0): steps suggested by AI from the pull request. review.steps.suggest
// builds what is sent (the pull request's title and body, its changed file names and the session's step titles,
// never code, `.env`, a token, evidence, a capture or a note) as an ai.context preview the user reads first; ai.complete
// sends exactly that. What comes back is untrusted: the renderer reads at most STEP_SUGGESTIONS_MAX suggestions with
// StepSuggestionSchema and shows them as text, and the tester adds each one with Add, as a step marked `suggested`.
// Nothing is added, answered or posted by itself.

/** What a suggestion request may send, and how many suggestions are read back. */
export const STEP_SUGGEST_LIMITS = {
  /** The pull request's body, in UTF-8 bytes; cut beyond. */
  body: 8 * 1024,
  /** Changed file names, the first of them. */
  files: 300,
  suggestions: 10,
} as const;

export interface StepSuggestion {
  title: string;
  detail: string | null;
}

/** One suggestion as the AI's answer gives it: a one-line title of at most 200 characters, a detail of at most 2,000. */
export const StepSuggestionSchema = z.object({
  title: StepTitleSchema,
  detail: z.string().trim().max(REVIEW_LIMITS.stepDetail).nullable().default(null),
});

export const StepSuggestionsSchema = z.array(StepSuggestionSchema).max(STEP_SUGGEST_LIMITS.suggestions);

/**
 * One of the tester's own steps in review.sessions.update's `extraSteps`: a title they typed, or (2.71.0) a suggestion
 * they added, which keeps its detail and is marked `suggested`.
 */
export const ExtraStepSchema = z.union([
  StepTitleSchema,
  z.strictObject({
    title: StepTitleSchema,
    detail: z.string().max(REVIEW_LIMITS.stepDetail).nullable(),
    suggested: z.literal(true),
  }),
]);
export type ExtraStep = z.infer<typeof ExtraStepSchema>;
