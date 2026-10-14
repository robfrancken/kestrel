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
