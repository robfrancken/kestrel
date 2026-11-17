// Where focus goes when an action replaces the control it came from (the keyboard hunt of 2026-11-18). A control that
// opens a screen or a dialog and then disappears leaves focus on the page body, so a keyboard or screen-reader user
// loses their place: these move it to what replaced the control, or to what will still be there when a dialog closes.

/** Whether nothing holds focus: it fell to the page body when the focused control left the page. */
export const focusLost = (): boolean => document.activeElement === null || document.activeElement === document.body;

/** Focuses `element` when nothing holds focus, so new content takes the place of the control that opened it. */
export function takeFocusIfLost(element: HTMLElement | null | undefined): void {
  if (element && focusLost()) element.focus();
}

/**
 * Focuses the element with `testId`, if it is on the page. A dialog opened from a menu item returns focus to what was
 * focused when it opened, so focusing the menu's trigger first makes the dialog return there instead of to the item,
 * which is gone by then.
 */
export function focusTestId(testId: string): void {
  document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(testId)}"]`)?.focus();
}
