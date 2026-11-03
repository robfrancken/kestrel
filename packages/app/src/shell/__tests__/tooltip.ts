import { nextTick } from 'vue';

// UI clarity, pass 2: a test reads a control's tooltip by focusing it, which opens a tooltip at once (hovering waits out
// the provider's delay). A control that is off can't take focus, but its trigger still opens on the event. The
// content's own testid is the control's with `.tooltip` added. Its text is read without the copy reka-ui gives screen
// readers, which keeps the text it had when the tooltip opened.
export async function tooltipOf(testId: string): Promise<string> {
  document.querySelector(`[data-testid="${testId}"]`)?.dispatchEvent(new FocusEvent('focus'));
  await nextTick();
  await nextTick();
  const content = document.querySelector(`[data-testid="${testId}.tooltip"]`)?.cloneNode(true);
  if (!(content instanceof HTMLElement)) return '';
  content.querySelectorAll('[role="tooltip"]').forEach((copy) => copy.remove());
  return content.textContent?.trim() ?? '';
}

const byTestId = (testId: string): HTMLElement | null => document.querySelector(`[data-testid="${testId}"]`);

/** Whether a `CommonButton` is off through its `disabledReason`: aria-disabled, so it still takes focus. */
export const inert = (testId: string): boolean => byTestId(testId)?.getAttribute('aria-disabled') === 'true';

/** Whether a `CommonButton` is off either way: `disabled`, or aria-disabled through its `disabledReason`. */
export const off = (testId: string): boolean =>
  byTestId(testId)?.hasAttribute('disabled') === true || inert(testId);

/**
 * The reason such a button announces, or null while it is on. `CommonButton` adds the reason's id last to any
 * aria-describedby the call site passes, so that is the one read.
 */
export function reasonOf(testId: string): string | null {
  const ids = inert(testId) ? (byTestId(testId)?.getAttribute('aria-describedby')?.split(' ') ?? []) : [];
  const id = ids.at(-1);
  return id ? (document.getElementById(id)?.textContent?.trim() ?? null) : null;
}
