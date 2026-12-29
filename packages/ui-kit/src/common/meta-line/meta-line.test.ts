import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonMetaLine } from '.';

// Calm-UI pass (2026-12-29): a header's facts as one line of text, not chips.

describe('CommonMetaLine', () => {
  it('shows each fact in order, in plain text, with the consumer attributes', () => {
    const line = mount(CommonMetaLine, {
      attrs: { 'data-testid': 'header.meta' },
      slots: { default: () => [h('span', 'local.sqlite'), h('span', '350 rows')] },
    });
    expect(line.attributes('data-testid')).toBe('header.meta');
    expect(line.findAll('span').map((span) => span.text())).toEqual(['local.sqlite', '350 rows']);
    expect(line.classes()).toContain('text-text-2');
  });
});
