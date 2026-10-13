import { describe, expect, it } from 'vitest';

import { contrastRatio, over, parseColor, toHex, toOklch, type Rgba } from '../color';

const parse = (value: string): Rgba => {
  const color = parseColor(value);
  if (!color) throw new Error(`"${value}" did not parse`);
  return color;
};

/** Each channel within one step of 255 of the expected hex. */
function expectNear(color: Rgba, hex: string): void {
  const expected = parse(hex);
  for (const channel of ['r', 'g', 'b'] as const) {
    expect(Math.abs(color[channel] - expected[channel]) * 255, channel).toBeLessThanOrEqual(1);
  }
}

describe('parseColor', () => {
  it('reads #rrggbb and #rrggbbaa in either case', () => {
    expect(parse('#336791')).toEqual({ r: 0x33 / 255, g: 0x67 / 255, b: 0x91 / 255, a: 1 });
    expect(parse('#FFFFFF80')).toEqual({ r: 1, g: 1, b: 1, a: 0x80 / 255 });
  });

  it('reads oklch() with numbers or percentages for lightness and alpha', () => {
    expectNear(parse('oklch(0.145 0 0)'), '#0a0a0a');
    expectNear(parse('oklch(14.5% 0 0)'), '#0a0a0a');
    expect(parse('oklch(1 0 0 / 10%)').a).toBeCloseTo(0.1, 10);
    expect(parse('oklch(1 0 0 / 0.25)').a).toBeCloseTo(0.25, 10);
  });

  it('clips colours outside sRGB into gamut', () => {
    const color = parse('oklch(0.7 0.4 150)');
    for (const channel of [color.r, color.g, color.b]) {
      expect(channel).toBeGreaterThanOrEqual(0);
      expect(channel).toBeLessThanOrEqual(1);
    }
  });

  it.each([
    '#fff',
    'red',
    'oklch(2 0 0)',
    'oklch(0.5 0 0 / 2)',
    'rgb(0 0 0)',
    '',
    '#12345g',
    'oklch(0.5 0 0',
  ])('rejects %j', (value) => {
    expect(parseColor(value)).toBeNull();
  });
});

describe('contrastRatio', () => {
  it('measures WCAG 2.x ratios', () => {
    expect(contrastRatio(parse('#000000'), parse('#ffffff'))).toBeCloseTo(21, 5);
    expect(contrastRatio(parse('#ffffff'), parse('#ffffff'))).toBeCloseTo(1, 5);
    expect(contrastRatio(parse('#ffffff'), parse('#000000'))).toBeCloseTo(21, 5);
  });

  it('composites a translucent foreground over the background first', () => {
    expect(contrastRatio(parse('#00000000'), parse('#ffffff'))).toBeCloseTo(1, 5);
  });
});

describe('over', () => {
  it('composites in sRGB like the browser', () => {
    const composite = over(parse('oklch(1 0 0 / 10%)'), parse('#0a0a0a'));
    expect(composite.a).toBe(1);
    expectNear(composite, '#232323');
  });
});

describe('toOklch', () => {
  it('finds the red hue and chroma of #dc2626', () => {
    const { l, c, h } = toOklch(parse('#dc2626'));
    expect(h).toBeGreaterThan(25);
    expect(h).toBeLessThan(29);
    expect(c).toBeGreaterThan(0.2);
    expect(l).toBeGreaterThan(0.5);
    expect(l).toBeLessThan(0.65);
  });

  it('gives hues in 0–360 and no chroma for greys', () => {
    expect(toOklch(parse('#2563eb')).h).toBeGreaterThan(250);
    expect(toOklch(parse('#808080')).c).toBeLessThan(1e-4);
  });
});

describe('toHex', () => {
  it('round-trips #336791', () => {
    expect(toHex(parse('#336791'))).toBe('#336791');
  });

  it('writes an oklch() colour as #rrggbb', () => {
    expect(toHex(parse('oklch(1 0 0)'))).toBe('#ffffff');
  });
});
