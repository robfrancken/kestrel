import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonStatusLine } from '.';

// UI design pass (UI-1b): status in words, with a small dot for its tone. The dot is decoration; the sentence says it.

describe('CommonStatusLine', () => {
  it('shows the sentence after a dot the screen reader skips', () => {
    const line = mount(CommonStatusLine, { slots: { default: () => 'Running at shop.localhost:8180' } });
    expect(line.text()).toBe('Running at shop.localhost:8180');
    const dot = line.get('[data-slot="status-dot"]');
    expect(dot.attributes('aria-hidden')).toBe('true');
    expect(dot.text()).toBe('');
  });

  it.each([
    ['neutral', 'bg-text-3'],
    ['success', 'bg-success'],
    ['warning', 'bg-warning'],
    ['danger', 'bg-danger'],
    ['info', 'bg-info'],
  ] as const)('colours the dot for the %s tone', (tone, colour) => {
    const line = mount(CommonStatusLine, { props: { tone }, slots: { default: () => 'x' } });
    expect(line.attributes('data-tone')).toBe(tone);
    expect(line.get('[data-slot="status-dot"]').classes()).toContain(colour);
  });

  it('is neutral by default and keeps the consumer attributes', () => {
    const line = mount(CommonStatusLine, { attrs: { 'data-testid': 'site.status', class: 'mt-1' } });
    expect(line.attributes('data-tone')).toBe('neutral');
    expect(line.attributes('data-testid')).toBe('site.status');
    expect(line.classes()).toContain('mt-1');
  });
});
