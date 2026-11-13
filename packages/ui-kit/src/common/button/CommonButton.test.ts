import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';

import CommonDropdownMenu from '../dropdown-menu/CommonDropdownMenu.vue';
import CommonDropdownMenuContent from '../dropdown-menu/CommonDropdownMenuContent.vue';
import CommonDropdownMenuTrigger from '../dropdown-menu/CommonDropdownMenuTrigger.vue';
import CommonTooltip from '../tooltip/CommonTooltip.vue';
import CommonTooltipProvider from '../tooltip/CommonTooltipProvider.vue';
import CommonTooltipTrigger from '../tooltip/CommonTooltipTrigger.vue';
import CommonButton from './CommonButton.vue';

// Design-language design DL2 and §3 item 3: the one primary action is a flat solid fill; the other variants sit on
// the ladder, and destructive is a soft danger fill, never white on red. The consumer's class still wins.

const classesOf = (props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) => {
  const wrapper = mount(CommonButton, { props, attrs, slots: { default: () => 'Run' } });
  const classes = wrapper.get('button').classes();
  wrapper.unmount();
  return classes;
};

describe('CommonButton variants', () => {
  // A link reads as text on the page, in the accent every theme checks for text (axe on Indigo night, dev run of
  // 2026-11-14): never the primary fill's colour.
  it('draws a link in the text accent, not the primary', () => {
    const classes = classesOf({ variant: 'link' });
    expect(classes).toContain('text-accent-strong');
    expect(classes).not.toContain('text-primary');
  });

  it('keeps the flat primary fill by default', () => {
    expect(classesOf()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']));
  });

  it.each([
    ['outline', ['border-line-strong', 'bg-transparent', 'hover:bg-surface-3', 'dark:bg-transparent']],
    ['secondary', ['bg-surface-3', 'text-text', 'hover:bg-surface-3/80']],
    ['ghost', ['hover:bg-surface-3', 'dark:hover:bg-surface-3']],
    ['destructive', ['border-danger/30', 'bg-danger-soft', 'text-danger', 'dark:bg-danger-soft']],
  ])('draws %s on the ladder', (variant, expected) => {
    expect(classesOf({ variant })).toEqual(expect.arrayContaining(expected));
  });

  it('draws destructive without white text or a red fill', () => {
    const classes = classesOf({ variant: 'destructive' });
    expect(classes).not.toContain('text-white');
    expect(classes).not.toContain('bg-destructive');
    expect(classes).not.toContain('dark:bg-destructive/60');
  });

  it("lets the consumer's class win", () => {
    const classes = classesOf({ variant: 'outline' }, { class: 'bg-surface-1' });
    expect(classes).toContain('bg-surface-1');
    expect(classes).not.toContain('bg-transparent');
  });

  it('still forwards attrs, the size default and the slot', () => {
    const wrapper = mount(CommonButton, {
      props: { variant: 'ghost' },
      attrs: { 'data-testid': 'probe' },
      slots: { default: () => 'Run' },
    });
    const button = wrapper.get('[data-testid="probe"]');
    expect(button.text()).toBe('Run');
    expect(button.classes()).toContain('h-8');
    wrapper.unmount();
  });
});

// A disabled button can't take focus, so a `title` saying why never reaches keyboard or screen-reader users (UI
// clarity backlog, 2026-11-03). With `disabledReason`, the button stays focusable but inert (aria-disabled), and the
// reason shows as a tooltip on hover and focus and is the button's description.
describe('CommonButton disabledReason', () => {
  const REASON = 'Stop the site first.';
  let mounted: ReturnType<typeof mount> | null = null;
  afterEach(() => {
    mounted?.unmount();
    mounted = null;
    document.body.innerHTML = '';
  });

  const mountButton = (props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) => {
    mounted = mount(CommonButton, {
      props,
      attrs: { 'data-testid': 'probe', ...attrs },
      slots: { default: () => 'Restore' },
      attachTo: document.body,
    });
    return mounted;
  };
  const button = (): HTMLButtonElement => document.querySelector<HTMLButtonElement>('[data-testid="probe"]')!;

  it('changes nothing without the prop', () => {
    const onClick = vi.fn();
    mountButton({}, { disabled: true, onClick });
    expect(button().disabled).toBe(true);
    expect(button().hasAttribute('aria-disabled')).toBe(false);
    expect(button().hasAttribute('aria-describedby')).toBe(false);
    expect(button().hasAttribute('data-state')).toBe(false);
    expect(button().classList).not.toContain('opacity-50');
    mounted!.unmount();
    mountButton({ disabledReason: '' }, { onClick });
    button().click();
    expect(onClick).toHaveBeenCalledOnce();
    expect(button().hasAttribute('aria-disabled')).toBe(false);
  });

  it('is aria-disabled instead of disabled, even when disabled is passed too, and keeps the disabled look', () => {
    mountButton({ disabledReason: REASON }, { disabled: true });
    expect(button().getAttribute('aria-disabled')).toBe('true');
    expect(button().disabled).toBe(false);
    expect(button().hasAttribute('disabled')).toBe(false);
    expect(button().classList).toContain('opacity-50');
    expect(button().textContent).toBe('Restore');
  });

  it.each([
    [undefined, 'hover:bg-primary', 'hover:bg-primary/90'],
    ['outline', 'hover:bg-transparent', 'hover:bg-surface-3'],
    ['ghost', 'hover:bg-transparent', 'hover:bg-surface-3'],
    ['destructive', 'hover:bg-danger-soft', 'hover:bg-danger-soft/80'],
  ])('keeps a %s button still on hover, as a disabled one is', (variant, still, moving) => {
    mountButton({ variant, disabledReason: REASON });
    expect(button().classList).toContain(still);
    expect(button().classList).not.toContain(moving);
  });

  it('stays focusable', () => {
    mountButton({ disabledReason: REASON });
    expect(button().tabIndex).toBe(0);
    button().focus();
    expect(document.activeElement).toBe(button());
  });

  it('ignores click, Enter and Space', async () => {
    const onClick = vi.fn();
    const onKeydown = vi.fn();
    const onSubmit = vi.fn((event: Event) => event.preventDefault());
    const form = document.createElement('form');
    form.addEventListener('submit', onSubmit);
    document.body.append(form);
    mounted = mount(CommonButton, {
      props: { disabledReason: REASON },
      attrs: { 'data-testid': 'probe', type: 'submit', onClick, onKeydown },
      slots: { default: () => 'Restore' },
      attachTo: form,
    });
    button().click();
    for (const key of ['Enter', ' ']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      button().dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(true);
    }
    await nextTick();
    expect(onClick).not.toHaveBeenCalled();
    expect(onKeydown).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    // Other keys still reach the consumer.
    button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onKeydown).toHaveBeenCalledOnce();
  });

  it('shows the reason as a tooltip on focus', async () => {
    mountButton({ disabledReason: REASON });
    expect(document.querySelector('[data-slot="tooltip-content"]')).toBeNull();
    button().focus();
    await flushPromises();
    expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toContain(REASON);
  });

  it('shows the reason as a tooltip on hover', async () => {
    vi.useFakeTimers();
    try {
      mountButton({ disabledReason: REASON });
      button().dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse', bubbles: true }));
      await vi.runAllTimersAsync();
      expect(document.querySelector('[data-slot="tooltip-content"]')?.textContent).toContain(REASON);
    } finally {
      vi.useRealTimers();
    }
  });

  it('points aria-describedby at the reason, which is not part of its name', async () => {
    mountButton({ disabledReason: REASON });
    const describedBy = button().getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toBe(REASON);
    expect(button().contains(document.getElementById(describedBy!))).toBe(false);
    await mounted!.setProps({ disabledReason: 'Wait for the change in progress to finish.' });
    expect(document.getElementById(button().getAttribute('aria-describedby')!)?.textContent).toBe(
      'Wait for the change in progress to finish.',
    );
  });

  it('ignores the once and capture click listeners too', () => {
    const onClickOnce = vi.fn();
    const onClickCapture = vi.fn();
    mountButton({ disabledReason: REASON }, { onClickOnce, onClickCapture });
    button().click();
    expect(onClickOnce).not.toHaveBeenCalled();
    expect(onClickCapture).not.toHaveBeenCalled();
  });

  it('keeps a dropdown menu it triggers shut, while Tab still reaches the consumer', async () => {
    const onKeydown = vi.fn();
    mounted = mount(
      () =>
        h(CommonDropdownMenu, null, () => [
          h(CommonDropdownMenuTrigger, { asChild: true }, () =>
            h(CommonButton, { 'data-testid': 'probe', disabledReason: REASON, onKeydown }, () => 'More'),
          ),
          h(CommonDropdownMenuContent, null, () => h('span', { 'data-testid': 'menu' }, 'Menu')),
        ]),
      { attachTo: document.body },
    );
    button().dispatchEvent(new PointerEvent('pointerdown', { button: 0, bubbles: true, cancelable: true }));
    button().click();
    for (const key of ['Enter', ' ', 'ArrowDown', 'ArrowUp']) {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      button().dispatchEvent(event);
      expect(event.defaultPrevented, key).toBe(true);
    }
    await flushPromises();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(document.querySelector('[data-testid="menu"]')).toBeNull();
    expect(onKeydown).not.toHaveBeenCalled();
    button().dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(onKeydown).toHaveBeenCalledOnce();
  });

  it("adds the reason to the consumer's aria-describedby", () => {
    mountButton({ disabledReason: REASON }, { 'aria-describedby': 'hint' });
    const ids = button().getAttribute('aria-describedby')!.split(' ');
    expect(ids[0]).toBe('hint');
    expect(ids).toHaveLength(2);
    expect(document.getElementById(ids[1]!)?.textContent).toBe(REASON);
  });

  it('warns once when it sits inside another tooltip, which would show two', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const inTooltip = () =>
        h(CommonTooltipProvider, null, () =>
          h(CommonTooltip, null, () =>
            h(CommonTooltipTrigger, { asChild: true }, () =>
              h('span', [
                h(CommonButton, { disabledReason: REASON }, () => 'A'),
                h(CommonButton, { disabledReason: REASON }, () => 'B'),
              ]),
            ),
          ),
        );
      mounted = mount(inTooltip, { attachTo: document.body });
      const nested = warn.mock.calls.filter((call) => String(call[0]).includes('inside another tooltip'));
      expect(nested).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('does not warn on its own', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      mountButton({ disabledReason: REASON });
      expect(
        warn.mock.calls.filter((call) => String(call[0]).includes('inside another tooltip')),
      ).toHaveLength(0);
    } finally {
      warn.mockRestore();
    }
  });

  it('keeps focus on the button when the reason comes and goes', async () => {
    const onClick = vi.fn();
    mountButton({ disabledReason: REASON }, { onClick });
    button().focus();
    await mounted!.setProps({ disabledReason: undefined });
    await nextTick();
    expect(document.activeElement).toBe(button());
    button().click();
    expect(onClick).toHaveBeenCalledOnce();
    await mounted!.setProps({ disabledReason: REASON });
    await nextTick();
    expect(document.activeElement).toBe(button());
    expect(button().getAttribute('aria-disabled')).toBe('true');
  });
});
