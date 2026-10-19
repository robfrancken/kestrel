import type { CodeLintFinding } from '@suite/contracts';
import { onScopeDispose, shallowRef, watch, type ShallowRef } from 'vue';

import { workbench } from './context';

// The pre-run lint in the editor (query-lens design §5.6, amendment 5): code.lint 300 ms after the last edit, in every
// environment. Whether a finding changes the approval is the core's business; here it is only shown.

export const LINT_DEBOUNCE_MS = 300;

type Lint = (code: string) => Promise<readonly CodeLintFinding[]>;

const coreLint: Lint = (code) => workbench().core.code.lint({ code });

/**
 * The findings for the text as it is now. A reply for older text is dropped, and a failed call clears nothing: the
 * next edit asks again.
 */
export function useLint(
  text: () => string | undefined,
  lint: Lint = coreLint,
): { findings: ShallowRef<readonly CodeLintFinding[]> } {
  const findings = shallowRef<readonly CodeLintFinding[]>([]);
  let timer: ReturnType<typeof setTimeout> | null = null;
  let asked = 0;

  async function check(code: string): Promise<void> {
    const mine = ++asked;
    try {
      const found = await lint(code);
      if (mine === asked && text() === code) findings.value = found;
    } catch {
      // Kept as it was: the lint is advisory, and the next edit asks again.
    }
  }

  watch(
    text,
    (code) => {
      if (timer !== null) clearTimeout(timer);
      timer = code === undefined ? null : setTimeout(() => void check(code), LINT_DEBOUNCE_MS);
    },
    { immediate: true },
  );
  onScopeDispose(() => {
    if (timer !== null) clearTimeout(timer);
  });

  return { findings };
}
