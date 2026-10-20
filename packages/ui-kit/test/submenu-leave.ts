import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it } from 'vitest';
import { nextTick, type Component } from 'vue';

const byTestId = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/**
 * ROB-127, ROB-134: a pointer that leaves a submenu's trigger straight into that submenu keeps it open, whichever
 * way the pointer last moved; leaving anywhere else still closes it.
 *
 * `Menu` renders a menu with an item `open` and a sub-trigger `copyAs` whose submenu holds an item `csv` (by
 * data-testid). The menu is open once it mounts, or once `openMenu` has run.
 */
export function describeSubmenuLeaveGuard(name: string, Menu: Component, openMenu?: () => void): void {
  async function openSubmenu(): Promise<HTMLElement> {
    mount(Menu, { attachTo: document.body });
    openMenu?.();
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

  describe(name, () => {
    afterEach(() => {
      document.body.innerHTML = '';
    });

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
}
