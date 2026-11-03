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
