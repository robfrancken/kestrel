import { describe, expect, it } from 'vitest';

import { AI_PART_KINDS, AiContextPreviewSchema } from '#contracts/ai';
import { CORE_METHODS } from '#contracts/methods';
import { ReviewStepSchema, SessionPatchSchema } from '../sessions';
import {
  ExtraStepSchema,
  STEP_SUGGEST_LIMITS,
  StepSuggestionSchema,
  StepSuggestionsSchema,
} from '../suggest';

// Review Phase 3 plan §3.2.4 (WP 5.16, 2.71.0): steps suggested by AI from the pull request. review.steps.suggest
// answers what would be sent as an ai.context preview, always for review; what comes back is read with the suggestion
// schemas, and an added suggestion is one of the tester's steps, marked `suggested`.

describe('steps suggested by AI', () => {
  it('answers what would be sent, as the AI layer previews it, for a session', () => {
    const suggest = CORE_METHODS['review.steps.suggest'];
    expect(suggest.params.parse({ sessionId: 's1' })).toEqual({ sessionId: 's1' });
    expect(suggest.params.safeParse({ sessionId: 's1', prompt: 'more' }).success).toBe(false);
    expect(suggest.result).toBe(AiContextPreviewSchema);
    expect(suggest.impl).toBe('5.16');
  });

  it('names the pull request, its files and the steps as parts of what is sent', () => {
    expect(AI_PART_KINDS).toEqual(expect.arrayContaining(['pullRequest', 'files', 'steps']));
    const preview = {
      hash: 'a'.repeat(64),
      provider: { id: 'p1', name: 'Anthropic', host: 'api.anthropic.com', local: false },
      model: 'claude-sonnet-4-5',
      system: 'Suggest steps.',
      user: '…',
      parts: [
        { kind: 'pullRequest', bytes: 120, count: null, truncated: false },
        { kind: 'files', bytes: 300, count: 4, truncated: false },
        { kind: 'steps', bytes: 80, count: 7, truncated: false },
      ],
      estimatedTokens: 170,
      needsReview: true,
      blocked: null,
    };
    expect(AiContextPreviewSchema.parse(preview)).toEqual(preview);
  });

  it('reads a suggestion as a one-line title of at most 200 characters and a detail of at most 2,000', () => {
    expect(StepSuggestionSchema.parse({ title: '  Refund twice  ' })).toEqual({
      title: 'Refund twice',
      detail: null,
    });
    expect(StepSuggestionSchema.parse({ title: 'Refund twice', detail: 'From two tabs.' }).detail).toBe(
      'From two tabs.',
    );
    for (const bad of [
      { title: '' },
      { title: 'x'.repeat(201) },
      { title: 'Two\nlines' },
      { title: 'Ok', detail: 'x'.repeat(2_001) },
      { title: 42 },
    ])
      expect(StepSuggestionSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it(`reads at most ${STEP_SUGGEST_LIMITS.suggestions} suggestions, and bounds what is sent`, () => {
    const one = { title: 'Step', detail: null };
    expect(StepSuggestionsSchema.safeParse(Array.from({ length: 10 }, () => one)).success).toBe(true);
    expect(StepSuggestionsSchema.safeParse(Array.from({ length: 11 }, () => one)).success).toBe(false);
    expect(STEP_SUGGEST_LIMITS).toEqual({ body: 8 * 1024, files: 300, suggestions: 10 });
  });

  it('adds a suggestion as a tester’s step with its detail, marked suggested', () => {
    const added = { title: 'Refund twice', detail: 'From two tabs.', suggested: true };
    expect(SessionPatchSchema.parse({ extraSteps: ['Typed by me', added] })).toEqual({
      extraSteps: ['Typed by me', added],
    });
    for (const bad of [
      { title: 'Refund twice', detail: null },
      { title: 'Refund twice', detail: null, suggested: false },
      { title: 'Refund twice', detail: null, suggested: true, result: 'pass' },
    ])
      expect(ExtraStepSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('marks a step added from a suggestion, and parses a step without the mark as before', () => {
    const step = {
      id: 'added-refund-twice',
      title: 'Refund twice',
      detail: 'From two tabs.',
      paths: [],
      roles: [],
      addedByTester: true,
      result: null,
      note: '',
    };
    expect(ReviewStepSchema.parse(step)).not.toHaveProperty('suggested');
    expect(ReviewStepSchema.parse({ ...step, suggested: true }).suggested).toBe(true);
  });
});
