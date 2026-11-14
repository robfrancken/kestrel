import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { h } from 'vue';

import { CommonIconTile } from '.';

// UI design pass §1b: a rounded square tinted with its colour, holding the icon in that colour; else the neutral grey
// tile with the icon in the text colour. No colour per applet (principle 8, option C).

const styleOf = (props: Record<string, unknown>) =>
  mount(CommonIconTile, { props, slots: { default: () => h('svg') } }).attributes('style') ?? '';

describe('CommonIconTile', () => {
  it('is the grey tile with its icon in the text colour by default', () => {
    const tile = mount(CommonIconTile, { attrs: { 'data-testid': 't' } });
    expect(tile.attributes('style')).toContain('--tile: var(--muted-foreground)');
    expect(tile.attributes('style')).toContain('--tile-ink: var(--foreground)');
    expect(tile.attributes('data-tone')).toBe('neutral');
    expect(tile.attributes('data-applet')).toBeUndefined();
    expect(tile.attributes('data-testid')).toBe('t');
  });

  it('takes a status tone, its icon in that colour', () => {
    expect(styleOf({ tone: 'danger' })).toContain('--tile: var(--danger)');
    expect(styleOf({ tone: 'danger' })).toContain('--tile-ink: var(--danger)');
  });

  it.each([
    [30, 8, 14],
    [36, 10, 16],
    [44, 12, 20],
  ] as const)('is %ipx with a %ipx radius and a %ipx icon', (size, radius, icon) => {
    const style = styleOf({ size });
    expect(style).toContain(`width: ${size}px`);
    expect(style).toContain(`border-radius: ${radius}px`);
    expect(style).toContain(`--tile-icon: ${icon}px`);
  });

  it('holds the icon', () => {
    expect(
      mount(CommonIconTile, { slots: { default: () => h('svg') } })
        .find('svg')
        .exists(),
    ).toBe(true);
  });
});
