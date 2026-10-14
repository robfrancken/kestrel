import { mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, shallowRef, useTemplateRef } from 'vue';

import { useActiveOptionInView } from '../composables/listbox';

// The command palette and Open Anything keep focus in their input (aria-activedescendant), so moving the highlight with
// the arrow keys has to scroll the list itself; a stationary pointer under the scrolled list must not take it back.

afterEach(() => vi.restoreAllMocks());

/** A listbox with a labelled group of two options, then a bare option, and the composable wired to `active`. */
function setup(initial: string | undefined = undefined) {
  const scrolled: string[] = [];
  const calls: unknown[] = [];
  vi.spyOn(HTMLElement.prototype, 'scrollIntoView').mockImplementation(function (this: HTMLElement, options) {
    scrolled.push(this.id);
    calls.push(options);
  });
  const active = shallowRef(initial);
  const shown = shallowRef(true);
  let pointerMoved: (event: MouseEvent) => boolean = () => true;
  const List = defineComponent({
    setup() {
      const list = useTemplateRef<HTMLElement>('list');
      ({ pointerMoved } = useActiveOptionInView(list, active));
      return () =>
        shown.value
          ? h('div', { ref: 'list', role: 'listbox' }, [
              h('div', { role: 'group' }, [
                h('div', { id: 'label-a' }, 'Group A'),
                h('div', { id: 'a1', role: 'option' }),
                h('div', { id: 'a2', role: 'option' }),
              ]),
              h('div', { role: 'group' }, [h('div', { id: 'b1', role: 'option' })]),
            ])
          : null;
    },
  });
  const wrapper = mount(List, { attachTo: document.body });
  const move = (x: number, y: number) =>
    pointerMoved(new MouseEvent('mousemove', { clientX: x, clientY: y }));
  return { wrapper, active, shown, scrolled, calls, move };
}

describe('useActiveOptionInView', () => {
  it('scrolls the newly active option into view, nearest edge, inside the list only', async () => {
    const { wrapper, active, scrolled, calls } = setup();
    active.value = 'a2';
    await nextTick();
    expect(scrolled).toEqual(['a2']);
    expect(calls).toEqual([{ block: 'nearest', container: 'nearest' }]);
    wrapper.unmount();
  });

  it('brings a group label into view with the first option under it', async () => {
    const { wrapper, active, scrolled } = setup('a2');
    active.value = 'a1';
    await nextTick();
    expect(scrolled).toEqual(['label-a', 'a1']);
    active.value = 'b1';
    await nextTick();
    expect(scrolled).toEqual(['label-a', 'a1', 'b1']);
    wrapper.unmount();
  });

  it('does nothing when the id has no option in the list', async () => {
    const { wrapper, active, scrolled } = setup('a1');
    active.value = 'missing';
    await nextTick();
    active.value = undefined;
    await nextTick();
    expect(scrolled).toEqual([]);
    wrapper.unmount();
  });

  it('follows the pointer only once it has moved', () => {
    const { wrapper, move } = setup();
    // The first event may come from a still pointer the list scrolled under; it only records where the pointer is.
    expect(move(10, 20)).toBe(false);
    expect(move(10, 20)).toBe(false);
    expect(move(11, 20)).toBe(true);
    expect(move(11, 20)).toBe(false);
    expect(move(11, 25)).toBe(true);
    wrapper.unmount();
  });

  it('forgets the pointer when the list closes, so a reopened list starts over', async () => {
    const { wrapper, shown, move } = setup();
    move(10, 20);
    expect(move(11, 20)).toBe(true);
    shown.value = false;
    await nextTick();
    shown.value = true;
    await nextTick();
    // The pointer now rests somewhere else, and the list opened under it.
    expect(move(300, 200)).toBe(false);
    wrapper.unmount();
  });
});
