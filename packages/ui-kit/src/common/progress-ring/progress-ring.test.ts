import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonProgressRing } from '.';

// UI design pass §1b: a ring with "3/7" in the middle, in the applet accent or green.

describe('CommonProgressRing', () => {
  it('is a progressbar the consumer names, with "3/7" in the middle', () => {
    const ring = mount(CommonProgressRing, {
      props: { value: 3, max: 7 },
      attrs: { 'aria-label': '3 of 7 steps', 'data-testid': 'ring' },
    });
    expect(ring.attributes('role')).toBe('progressbar');
    expect(ring.attributes('aria-valuenow')).toBe('3');
    expect(ring.attributes('aria-valuemax')).toBe('7');
    expect(ring.attributes('aria-label')).toBe('3 of 7 steps');
    expect(ring.attributes('data-testid')).toBe('ring');
    expect(ring.get('text').text()).toBe('3/7');
  });

  it('fills its share of the circle in green by default, or the applet accent', () => {
    const half = mount(CommonProgressRing, { props: { value: 1, max: 2 } }).get(
      '[data-slot="progress-ring-value"]',
    );
    expect(half.attributes('stroke')).toBe('var(--success)');
    expect(half.attributes('stroke-dasharray')).toBe('56.5 113.1');
    const review = mount(CommonProgressRing, { props: { value: 1, max: 2, applet: 'review' } });
    expect(review.get('[data-slot="progress-ring-value"]').attributes('stroke')).toBe('var(--applet-review)');
  });

  it('draws only the track at zero, and clamps past the end', () => {
    expect(
      mount(CommonProgressRing, { props: { value: 0, max: 7 } })
        .find('[data-slot="progress-ring-value"]')
        .exists(),
    ).toBe(false);
    const over = mount(CommonProgressRing, { props: { value: 9, max: 7 } });
    expect(over.attributes('aria-valuenow')).toBe('7');
    expect(over.get('text').text()).toBe('7/7');
  });

  it('shows the label it is given instead', () => {
    expect(
      mount(CommonProgressRing, { props: { value: 1, max: 2, label: '50%' } })
        .get('text')
        .text(),
    ).toBe('50%');
  });
});
