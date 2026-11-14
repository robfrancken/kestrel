import { STEP_SUGGEST_LIMITS, StepSuggestionSchema, type StepSuggestion } from '@suite/contracts';

// Review Phase 3 plan §3.2.4: what the AI answered, read as suggestions. The answer is untrusted text: only a JSON array
// in it is read, each item through the contract's schema (a one-line title of at most 200 characters, a detail of at
// most 2,000); anything else is dropped, as is a title the session has already or one repeated, and at most 10 are
// kept. They are shown as text, never as HTML or Markdown.

const key = (title: string): string => title.trim().toLowerCase();

/** The suggestions in `answer`, in its order, without the steps the session has (`steps`, titles). */
export function readSuggestions(answer: string, steps: readonly string[]): StepSuggestion[] {
  const start = answer.indexOf('[');
  const end = answer.lastIndexOf(']');
  if (start < 0 || end < start) return [];
  let listed: unknown;
  try {
    listed = JSON.parse(answer.slice(start, end + 1));
  } catch {
    return [];
  }
  if (!Array.isArray(listed)) return [];
  const seen = new Set(steps.map(key));
  const read: StepSuggestion[] = [];
  for (const item of listed) {
    const parsed = StepSuggestionSchema.safeParse(item);
    if (!parsed.success || seen.has(key(parsed.data.title))) continue;
    seen.add(key(parsed.data.title));
    read.push(parsed.data);
    if (read.length === STEP_SUGGEST_LIMITS.suggestions) break;
  }
  return read;
}
