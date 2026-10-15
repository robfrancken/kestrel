import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import StatusPill from '../StatusPill.vue';

// The soft status pill for states the app produces (design-language design §3 item 4): a 5 px dot in the text
// colour and always a text label, so colour is never the only signal.

const TONES = {
  success: ['bg-success-soft', 'text-success'],
  warning: ['bg-warning-soft', 'text-warning'],
  neutral: ['bg-neutral-soft', 'text-neutral'],
  danger: ['bg-danger-soft', 'text-danger'],
} as const;

describe('StatusPill', () => {
  it.each(Object.entries(TONES))('draws %s in its soft tokens', (tone, classes) => {
    const wrapper = mount(StatusPill, { props: { tone: tone as keyof typeof TONES, label: 'Done' } });
    const root = wrapper.get('[data-testid="shared.statusPill"]');
    expect(root.classes()).toEqual(expect.arrayContaining([...classes, 'rounded-full', 'font-medium']));
    expect(root.attributes('data-tone')).toBe(tone);
    expect(root.text()).toBe('Done');
    wrapper.unmount();
  });

  it('has a 5 px dot in the text colour, hidden from assistive tech', () => {
    const wrapper = mount(StatusPill, { props: { tone: 'success', label: 'Done' } });
    const dot = wrapper.get('span[aria-hidden="true"]');
    expect(dot.classes()).toEqual(expect.arrayContaining(['size-[5px]', 'rounded-full', 'bg-current']));
    expect(dot.text()).toBe('');
    wrapper.unmount();
  });

  it('takes the caller test id', () => {
    const wrapper = mount(StatusPill, {
      props: { tone: 'danger', label: 'Failed' },
      attrs: { 'data-testid': 'job.status' },
    });
    expect(wrapper.find('[data-testid="job.status"]').exists()).toBe(true);
    expect(wrapper.find('[data-testid="shared.statusPill"]').exists()).toBe(false);
    wrapper.unmount();
  });
});
