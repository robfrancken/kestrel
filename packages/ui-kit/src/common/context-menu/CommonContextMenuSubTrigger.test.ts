import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { h, nextTick } from 'vue';

import CommonContextMenu from './CommonContextMenu.vue';
import CommonContextMenuContent from './CommonContextMenuContent.vue';
import CommonContextMenuItem from './CommonContextMenuItem.vue';
import CommonContextMenuSub from './CommonContextMenuSub.vue';
import CommonContextMenuSubContent from './CommonContextMenuSubContent.vue';
import CommonContextMenuSubTrigger from './CommonContextMenuSubTrigger.vue';
import CommonContextMenuTrigger from './CommonContextMenuTrigger.vue';

// ROB-127: a pointer that leaves a submenu's trigger straight into that submenu keeps it open, whichever way the
// pointer last moved; leaving anywhere else still closes it.

const Menu = {
  render: () =>
    h(CommonContextMenu, null, () => [
      h(CommonContextMenuTrigger, { 'data-testid': 'area' }, () => 'Right-click here'),
      h(CommonContextMenuContent, null, () => [
        h(CommonContextMenuItem, { 'data-testid': 'open' }, () => 'Open'),
        h(CommonContextMenuSub, null, () => [
          h(CommonContextMenuSubTrigger, { 'data-testid': 'copyAs' }, () => 'Copy as'),
          h(CommonContextMenuSubContent, null, () =>
            h(CommonContextMenuItem, { 'data-testid': 'csv' }, () => 'CSV'),
          ),
        ]),
      ]),
    ]),
};

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

async function openSubmenu(): Promise<HTMLElement> {
  mount(Menu, { attachTo: document.body });
  byTestId('area')?.dispatchEvent(
    new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 10, clientY: 10 }),
  );
  await flushPromises();
  const trigger = byTestId('copyAs');
  if (!trigger) throw new Error('The menu did not open');
  trigger.focus();
  trigger.click();
  await flushPromises();
  expect(trigger.getAttribute('aria-expanded')).toBe('true');
  return trigger;
}

async function leave(trigger: HTMLElement, to: Element | null): Promise<void> {
  trigger.dispatchEvent(new PointerEvent('pointerleave', { pointerType: 'mouse', relatedTarget: to }));
  await nextTick();
  await flushPromises();
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('CommonContextMenuSubTrigger', () => {
  it('keeps its submenu open when the pointer leaves the trigger straight into it', async () => {
    const trigger = await openSubmenu();
    await leave(trigger, byTestId('csv'));
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(byTestId('csv')).not.toBeNull();
  });

  it('closes its submenu when the pointer leaves the trigger for another item', async () => {
    const trigger = await openSubmenu();
    await leave(trigger, byTestId('open'));
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });
});
