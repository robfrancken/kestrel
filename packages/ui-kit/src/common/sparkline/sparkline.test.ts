import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonSparkline } from '.';

// UI design pass §1b: a 2px line with no axes, grey or in a status tone (no colour per applet, principle 8).

describe('CommonSparkline', () => {
  it('draws the values left to right, the highest at the top, hidden from screen readers', () => {
    const line = mount(CommonSparkline, {
      props: { values: [0, 10, 5], width: 40, height: 22 },
      attrs: { 'data-testid': 'trend' },
    });
    expect(line.attributes('aria-hidden')).toBe('true');
    expect(line.attributes('data-testid')).toBe('trend');
    const polyline = line.get('polyline');
    expect(polyline.attributes('points')).toBe('0.0,21.0 20.0,1.0 40.0,11.0');
    expect(polyline.attributes('stroke')).toBe('var(--muted-foreground)');
    expect(polyline.attributes('stroke-width')).toBe('2');
  });

  it('draws a flat line for equal values, and nothing for fewer than two', () => {
    expect(
      mount(CommonSparkline, { props: { values: [3, 3], width: 10, height: 10 } })
        .get('polyline')
        .attributes('points'),
    ).toBe('0.0,9.0 10.0,9.0');
    expect(
      mount(CommonSparkline, { props: { values: [3] } })
        .find('svg')
        .exists(),
    ).toBe(false);
  });
});
