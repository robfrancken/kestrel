import type { FoundParameter } from '@suite/sql-tools';

import { emptyDraft, type ParamDraft } from './values';

// The values dialog's rows (WP 5.13, plan §2.3): one per distinct key, in order of first appearance.

/** More distinct parameters than this, and a run fails instead of opening the dialog. */
export const PARAMS_PROMPT_MAX = 200;

export interface ParamField {
  key: string;
  /** Every spelling of the key in the text (`$1`, `?1`), in order of first appearance. */
  labels: string[];
  draft: ParamDraft;
}

/** A parameter's label: its text, or `?n` for a bare `?`, whose key is its position. */
const labelOf = (parameter: FoundParameter): string =>
  parameter.text === '?' ? `?${parameter.key}` : parameter.text;

export function paramFields(
  found: readonly FoundParameter[],
  recall: (key: string) => ParamDraft | undefined,
): ParamField[] {
  const fields = new Map<string, ParamField>();
  for (const parameter of found) {
    const label = labelOf(parameter);
    const field = fields.get(parameter.key);
    if (!field)
      fields.set(parameter.key, {
        key: parameter.key,
        labels: [label],
        draft: recall(parameter.key) ?? emptyDraft(),
      });
    else if (!field.labels.includes(label)) field.labels.push(label);
  }
  return [...fields.values()];
}
