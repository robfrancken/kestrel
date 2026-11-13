import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';

import { CommonChip } from '.';

// UI design pass §1b: a fact is a small grey tag, optionally in mono.

describe('CommonChip', () => {
  it('shows its words in a grey tag and keeps the consumer attributes', () => {
    const chip = mount(CommonChip, {
      attrs: { 'data-testid': 'x.host' },
      slots: { default: () => 'shop.localhost' },
    });
    expect(chip.text()).toBe('shop.localhost');
    expect(chip.attributes('data-testid')).toBe('x.host');
    expect(chip.classes()).toEqual(expect.arrayContaining(['bg-neutral-soft', 'text-text-2']));
    expect(chip.classes()).not.toContain('font-mono');
  });

  it('sets a path or a SHA in mono', () => {
    expect(mount(CommonChip, { props: { mono: true } }).classes()).toContain('font-mono');
  });
});
