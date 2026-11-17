// Where focus goes when an action replaces the control it came from (the keyboard hunt of 2026-11-18). A control that
// opens a screen or a dialog and then disappears leaves focus on the page body, so a keyboard or screen-reader user
// loses their place: these move it to what replaced the control, or to what will still be there when a dialog closes.

/** Whether nothing holds focus: it fell to the page body when the focused control left the page. */
export const focusLost = (): boolean =>
  document.activeElement === null || document.activeElement === document.body;

/** Focuses `element` when nothing holds focus, so new content takes the place of the control that opened it. */
export function takeFocusIfLost(element: HTMLElement | null | undefined): void {
  if (element && focusLost()) element.focus();
}

/**
 * Focuses the element with `testId`, if it is on the page. A dialog returns focus to what was focused when it opened, so
 * focusing what will still be there, just before a control that goes away opens one, makes the dialog return there.
 */
export function focusTestId(testId: string): void {
  document.querySelector<HTMLElement>(`[data-testid="${CSS.escape(testId)}"]`)?.focus();
}

/**
 * For a dialog a menu item opens: the item is gone by the time the dialog closes, so the dialog would return focus to
 * the page body. Bind `onOpen` to the dialog content's open-auto-focus and `onClose` to its close-auto-focus: opened
 * from a menu, it returns focus to the menu's trigger (the menu names it in aria-labelledby).
 */
export function useMenuDialogFocus(): { onOpen(): void; onClose(event: Event): void } {
  let trigger: HTMLElement | null = null;
  return {
    onOpen() {
      const id = document.activeElement?.closest('[role="menu"]')?.getAttribute('aria-labelledby');
      trigger = id ? document.getElementById(id) : null;
    },
    onClose(event) {
      const back = trigger;
      trigger = null;
      if (!back?.isConnected) return;
      event.preventDefault();
      back.focus();
    },
  };
}
