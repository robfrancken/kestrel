import { toValue, watch, type MaybeRefOrGetter, type Ref } from 'vue';

// A listbox whose highlight moves while focus stays in an input (combobox + aria-activedescendant), as in the command
// palette and Open Anything: nothing scrolls the active option into view unless we do.

/** `container` (scroll only the nearest scroll container, never the dialog or page) isn't in TypeScript's DOM lib yet. */
const IN_LIST: ScrollIntoViewOptions & { container: 'nearest' } = { block: 'nearest', container: 'nearest' };

/**
 * Scrolls the option whose id is `activeId` into view inside `list` whenever it changes, instantly and by as little as
 * possible. The first option of a group brings the group's label (the element just before it) along. Returns
 * `pointerMoved`, for the options' mousemove: Chromium fires mousemove under a still pointer when the list scrolls
 * beneath it, and following that would take the highlight away from the keyboard.
 */
export function useActiveOptionInView(
  list: Readonly<Ref<HTMLElement | null>>,
  activeId: MaybeRefOrGetter<string | undefined>,
): { pointerMoved: (event: MouseEvent) => boolean } {
  watch(
    () => toValue(activeId),
    (id) => {
      const option = id ? list.value?.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`) : null;
      if (!option) return;
      const label = option.previousElementSibling;
      if (label instanceof HTMLElement && label.getAttribute('role') !== 'option')
        label.scrollIntoView(IN_LIST);
      option.scrollIntoView(IN_LIST);
    },
    { flush: 'post' },
  );

  let last: { x: number; y: number } | null = null;
  // A list that closes and reopens may open under a pointer that moved while it was closed.
  watch(list, () => (last = null));
  return {
    pointerMoved: (event) => {
      const moved = last !== null && (last.x !== event.clientX || last.y !== event.clientY);
      last = { x: event.clientX, y: event.clientY };
      return moved;
    },
  };
}
