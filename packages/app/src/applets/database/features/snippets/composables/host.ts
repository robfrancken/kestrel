import { shallowRef } from 'vue';

// What the feature's commands ask of the snippets panel (WP 5.13): snippets.show focuses its search, snippets.new opens
// the new-snippet dialog. The panel may not be mounted yet when a command runs, so the request waits here until it
// is. Escape in the panel gives the focus back to where it was before: the last element focused outside a dialog
// (the palette is one) and outside the panel.

export type PanelRequest = 'search' | 'new';

export const panelRequest = shallowRef<{ kind: PanelRequest; seq: number } | null>(null);
let seq = 0;
let lastOutside: HTMLElement | null = null;
let returnFocus: HTMLElement | null = null;

const PANEL = '[data-testid="snippets.panel"]';

/** Follows the focus while the feature is set up; returns the cleanup. */
export function trackFocus(): () => void {
  const onFocusIn = (event: FocusEvent): void => {
    const el = event.target;
    if (el instanceof HTMLElement && !el.closest(`[role="dialog"], ${PANEL}`)) lastOutside = el;
  };
  document.addEventListener('focusin', onFocusIn, true);
  return () => {
    document.removeEventListener('focusin', onFocusIn, true);
    lastOutside = null;
    returnFocus = null;
  };
}

export function requestPanel(kind: PanelRequest): void {
  returnFocus = lastOutside;
  panelRequest.value = { kind, seq: ++seq };
}

/** Takes the pending request, if any, so it runs once. */
export function takeRequest(): PanelRequest | null {
  const request = panelRequest.value;
  panelRequest.value = null;
  return request?.kind ?? null;
}

/** Focuses what had the focus before snippets.show; false when that is gone. */
export function restoreFocus(): boolean {
  const target = returnFocus;
  if (!target?.isConnected) return false;
  target.focus();
  return true;
}

/**
 * Focuses `focus()`'s element, and takes the focus back once if something outside `root` takes it within a second
 * with no key or pointer input in between: a command run from the palette, which gives the focus back to where it was
 * as it finishes closing, after the panel has focused its search.
 */
export function focusAndKeep(root: () => HTMLElement | null, focus: () => void): void {
  focus();
  const stop = (): void => {
    clearTimeout(timer);
    document.removeEventListener('focusin', reclaim, true);
    document.removeEventListener('keydown', stop, true);
    document.removeEventListener('pointerdown', stop, true);
  };
  const reclaim = (event: FocusEvent): void => {
    if (event.target instanceof Node && root()?.contains(event.target)) return;
    stop();
    focus();
  };
  const timer = setTimeout(stop, 1000);
  document.addEventListener('focusin', reclaim, true);
  document.addEventListener('keydown', stop, true);
  document.addEventListener('pointerdown', stop, true);
}
