import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import CommonBadge from './CommonBadge.vue';

// Design-language design DL2: a destructive badge is a soft danger pill, like the destructive button, never white on
// red. The other variants already draw from tokens. The consumer's class still wins.

const classesOf = (props: Record<string, unknown> = {}, attrs: Record<string, unknown> = {}) => {
  const wrapper = mount(CommonBadge, { props, attrs, slots: { default: () => 'Failed' } });
  const classes = wrapper.get('[data-slot="badge"]').classes();
  wrapper.unmount();
  return classes;
};

describe('CommonBadge variants', () => {
  it('draws destructive as a soft danger pill', () => {
    const classes = classesOf({ variant: 'destructive' });
    expect(classes).toEqual(expect.arrayContaining(['border-danger/30', 'bg-danger-soft', 'text-danger']));
    expect(classes).not.toContain('text-white');
    expect(classes).not.toContain('bg-destructive');
  });

  it('leaves the other variants as they are', () => {
    expect(classesOf()).toEqual(expect.arrayContaining(['bg-primary', 'text-primary-foreground']));
    expect(classesOf({ variant: 'outline' })).toContain('text-foreground');
  });

  it("lets the consumer's class win, and forwards attrs and the slot", () => {
    const wrapper = mount(CommonBadge, {
      props: { variant: 'destructive' },
      attrs: { class: 'text-warning', 'data-testid': 'probe' },
      slots: { default: () => 'Failed' },
    });
    const badge = wrapper.get('[data-testid="probe"]');
    expect(badge.text()).toBe('Failed');
    expect(badge.classes()).toContain('text-warning');
    expect(badge.classes()).not.toContain('text-danger');
    wrapper.unmount();
  });
});

// UI design pass §1b: a status badge is a dot and a short word, in a status tone; warning and danger sit in a soft
// pill, the quiet tones don't (calm-UI pass).
describe('CommonBadge tone', () => {
  it.each([
    ['success', 'bg-transparent', 'text-success'],
    ['warning', 'bg-warning-soft', 'text-warning'],
    ['danger', 'bg-danger-soft', 'text-danger'],
    ['info', 'bg-transparent', 'text-info'],
    ['neutral', 'bg-transparent', 'text-text-2'],
  ] as const)('draws the %s tone with a dot, in its tint or none', (tone, tint, text) => {
    const wrapper = mount(CommonBadge, { props: { tone }, slots: { default: () => 'Running' } });
    const badge = wrapper.get('[data-slot="badge"]');
    expect(badge.attributes('data-tone')).toBe(tone);
    expect(badge.classes()).toEqual(expect.arrayContaining([tint, text, 'rounded-full']));
    expect(badge.classes()).not.toContain('bg-primary');
    const dot = badge.get('[data-slot="badge-dot"]');
    expect(dot.attributes('aria-hidden')).toBe('true');
    expect(badge.text()).toBe('Running');
    wrapper.unmount();
  });

  it('draws no dot without a tone, and none when asked not to', () => {
    expect(
      mount(CommonBadge, { slots: { default: () => 'x' } })
        .find('[data-slot="badge-dot"]')
        .exists(),
    ).toBe(false);
    const plain = mount(CommonBadge, {
      props: { tone: 'neutral', dot: false },
      slots: { default: () => 'x' },
    });
    expect(plain.find('[data-slot="badge-dot"]').exists()).toBe(false);
    expect(plain.classes()).toContain('px-0');
  });
});
