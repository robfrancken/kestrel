import { STEP_SUGGEST_LIMITS, type AiContextPreview } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { aiStepsContext } from '#mock-core/runtime/ai-context';
import type { MockState } from '#mock-core/runtime/state';
import { pull } from './github';
import { session } from './sessions';

// review.steps.suggest in the mock (review Phase 3 plan §3.2.4, 2.71.0): the session's pull request title, its body
// cut at 8 KiB, its changed file names (the fixture's) and the step titles, as the AI context the user reads first.
// ai.complete then streams the mock AI's canned suggestions. Nothing else of the session is sent.

const encoder = new TextEncoder();

/** `text` cut to at most `max` UTF-8 bytes, at a character boundary. */
function cutBytes(text: string, max: number): string {
  if (encoder.encode(text).length <= max) return text;
  let kept = '';
  for (const char of text) {
    if (encoder.encode(kept + char).length > max) break;
    kept += char;
  }
  return kept;
}

export function suggestSteps(
  mock: MockState,
  sessionId: string,
  origin: OriginPort,
): Promise<AiContextPreview> {
  const s = session(mock, sessionId);
  const found = pull(mock, s.repository, s.number);
  return aiStepsContext(mock, origin, {
    title: s.title,
    body: cutBytes(found.body, STEP_SUGGEST_LIMITS.body),
    files: (found.files ?? []).slice(0, STEP_SUGGEST_LIMITS.files),
    steps: s.steps.map((step) => step.title),
  });
}
