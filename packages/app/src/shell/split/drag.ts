import { shallowRef, type ShallowRef } from 'vue';

// The tab being dragged (WP 5.14, plan §2.6), in this window only: each window is its own renderer, so a drag from
// another window or app finds nothing here and nothing reacts to it. Nothing is read from the drag's data, and only an
// empty entry of a type of our own goes into it, so no title or id leaves the window with a tab dragged out of it.

export interface TabDrag {
  tabId: string;
  /** The pane it was dragged from. */
  paneId: string;
}

const current = shallowRef<TabDrag | null>(null);

/** The tab this window is dragging, or null. */
export const dragging: Readonly<ShallowRef<TabDrag | null>> = current;

export function startDrag(event: Event, tabId: string, paneId: string): void {
  current.value = { tabId, paneId };
  const data = (event as DragEvent).dataTransfer;
  if (data) {
    data.effectAllowed = 'move';
    data.setData('application/x-suite-tab', '');
  }
}

export function endDrag(): void {
  current.value = null;
}

/** Lets a drop happen here, only for a tab this window is dragging. */
export function allowDrop(event: Event): boolean {
  if (!current.value) return false;
  event.preventDefault();
  const data = (event as DragEvent).dataTransfer;
  if (data) data.dropEffect = 'move';
  return true;
}
