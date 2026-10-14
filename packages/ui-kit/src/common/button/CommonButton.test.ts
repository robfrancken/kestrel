import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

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
