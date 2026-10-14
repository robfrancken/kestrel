import { describe, expect, it } from 'vitest';

import marks from '../assets/marks.json';
import { iconColours, iconSvg } from '../src/icon';
import { brand, type BrandIcon } from '../src/index';

const COLOURS = ['indigo', 'violet', 'blue', 'cyan', 'emerald', 'rose', 'fuchsia', 'ice'] as const;
const icon = (colour: BrandIcon['colour']): BrandIcon => ({ mark: 'profile', style: 'midnight', colour });

describe('iconColours', () => {
  it('gives the colourway with the style’s shared colours', () => {
    expect(iconColours(icon('blue'))).toEqual({
      label: 'Electric blue',
      tileTop: '#222a3a',
      tileBottom: '#0a0a0f',
      light: '#fff',
      glow: '#3b82f6',
      glowOpacity: 0.55,
      mark: { mid: '#bfdbfe', end: '#60a5fa' },
      shade: { start: '#93c5fd', end: '#2563eb' },
    });
  });
});

describe('iconSvg', () => {
  it.each(COLOURS)('draws the %s colourway', (colour) => {
    const svg = iconSvg(icon(colour), { size: 256 });
    const colours = iconColours(icon(colour));
    expect(svg).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="256" height="256" viewBox="0 0 100 100">/,
    );
    expect(svg).toMatch(/<\/svg>$/);
    for (const value of [
      colours.tileTop,
      colours.tileBottom,
      colours.glow,
      colours.mark.mid,
      colours.mark.end,
      colours.shade.start,
      colours.shade.end,
    ])
      expect(svg).toContain(`stop-color="${value}"`);
    expect(svg).toContain(`stop-opacity="${colours.glowOpacity}"`);
  });

  it('draws the mark’s main shape and its shade', () => {
    const svg = iconSvg(icon('blue'), { size: 256 });
    expect(svg).toContain(`d="${marks.profile.main}"`);
    expect(svg).toContain(`d="${marks.profile.shade}"`);
  });

  it('changes with the colour', () => {
    const drawn = new Set(COLOURS.map((colour) => iconSvg(icon(colour), { size: 256 })));
    expect(drawn.size).toBe(COLOURS.length);
  });

  it('centres a smaller tile on the canvas, as on the macOS icon grid', () => {
    const svg = iconSvg(icon('blue'), { size: 1024, tile: 824 });
    expect(svg).toMatch(/^<svg xmlns="[^"]+" width="1024" height="1024" viewBox="0 0 1024 1024">/);
    expect(svg).toContain('<g transform="translate(100 100) scale(8.24)">');
    expect(svg).toContain(`d="${marks.profile.main}"`);
  });

  it('names neither the product nor an applet', () => {
    const names = [brand.name, brand.executableName, ...Object.values(brand.applets).map((a) => a.name)].map(
      (name) => name.toLowerCase(),
    );
    for (const colour of COLOURS)
      for (const svg of [
        iconSvg(icon(colour), { size: 256 }),
        iconSvg(icon(colour), { size: 1024, tile: 824 }),
      ])
        for (const name of names) expect(svg.toLowerCase()).not.toContain(name);
  });
});
