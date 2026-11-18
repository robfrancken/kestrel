import { nextTick, shallowRef, type Ref } from 'vue';

// What panes need from the screen (WP 5.14, plan §2.5, §3): the live region that says what a keyboard or menu action
// did with the panes, and focusing a pane where its user left it. One per window.

export interface PaneUi {
  /** The live region's text; the split view renders it. */
  readonly message: Readonly<Ref<string>>;
  /** Says `text` politely, again even when it is what was said last. */
  announce(text: string): void;
  /** The element focus last entered in a pane (the pane calls it on focusin). */
  remember(paneId: string, element: HTMLElement): void;
  /**
   * After the next render, focuses a pane: the element last focused in it while it is still there ('last'), else its
   * front tab in the strip ('tab'), else its empty state's action or Close pane button, else its content.
   */
  focus(paneId: string, on?: 'last' | 'tab'): Promise<void>;
}

/** In order: the strip's front tab, then an empty pane's own actions, then its content (UI hunt 3, #3). */
const FALLBACKS = [
  '[role="tab"][aria-selected="true"]',
  '[data-testid="shared.emptyState.action"]',
  '[data-testid^="shell.pane."][data-testid$=".close"]',
  '[data-testid="shell.tabContent"]',
];

export function createPaneUi(): PaneUi {
  const message = shallowRef('');
  const last = new Map<string, HTMLElement>();

  /** A pane's element, matched by its id as data rather than built into a selector (ids come from storage). */
  const paneElement = (paneId: string): HTMLElement | null =>
    [...document.querySelectorAll<HTMLElement>('[data-pane-id]')].find(
      (el) => el.dataset.paneId === paneId,
    ) ?? null;

  return {
    message,
    announce(text) {
      message.value = '';
      void nextTick(() => {
        message.value = text;
      });
    },
    remember(paneId, element) {
      last.set(paneId, element);
    },
    async focus(paneId, on = 'last') {
      await nextTick();
      const pane = paneElement(paneId);
      if (!pane) return;
      const remembered = last.get(paneId);
      if (on === 'last' && remembered?.isConnected && pane.contains(remembered)) {
        remembered.focus();
        return;
      }
      for (const selector of FALLBACKS) {
        const found = pane.querySelector<HTMLElement>(selector);
        if (found) {
          found.focus();
          return;
        }
      }
    },
  };
}
