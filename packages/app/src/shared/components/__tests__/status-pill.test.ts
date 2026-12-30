import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import StatusPill from '../StatusPill.vue';

// The status badge for states the app produces (design-language design §3 item 4): the kit's status badge, a dot and
// always a text label, so colour is never the only signal. Warning and danger sit in a soft pill; success and neutral
// are the dot and the word (calm-UI pass).

const TONES = {
  success: ['bg-transparent', 'text-success'],
  warning: ['bg-warning-soft', 'text-warning'],
  neutral: ['bg-transparent', 'text-text-2'],
  danger: ['bg-danger-soft', 'text-danger'],
} as const;

describe('StatusPill', () => {
  it.each(Object.entries(TONES))('draws %s as the kit status badge in its tokens', (tone, classes) => {
    const wrapper = mount(StatusPill, { props: { tone: tone as keyof typeof TONES, label: 'Done' } });
    const root = wrapper.get('[data-testid="shared.statusPill"]');
    expect(root.attributes('data-slot')).toBe('badge');
    expect(root.classes()).toEqual(expect.arrayContaining([...classes, 'rounded-full']));
    expect(root.attributes('data-tone')).toBe(tone);
    expect(root.text()).toBe('Done');
    wrapper.unmount();
  });

  it('has the kit badge dot, hidden from assistive tech', () => {
    const wrapper = mount(StatusPill, { props: { tone: 'success', label: 'Done' } });
    const dot = wrapper.get('[data-slot="badge-dot"]');
    expect(dot.attributes('aria-hidden')).toBe('true');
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
