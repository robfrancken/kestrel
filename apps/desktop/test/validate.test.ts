import { describe, expect, it } from 'vitest';

import { background } from '../src/shared/validate';

// The window background (theming design §10): only '#rrggbb' reaches the main process.
describe('background', () => {
  it('accepts #rrggbb, in lower case', () => {
    expect(background('#0a0a0a')).toBe('#0a0a0a');
    expect(background('#0A0A0A')).toBe('#0a0a0a');
  });

  it.each([
    'oklch(0.1 0 0)',
    'var(--background)',
    'url(javascript:1)',
    '#fff',
    '#0a0a0aff',
    ' #0a0a0a',
    '#'.padEnd(100, 'a'),
    null,
    undefined,
    0x0a0a0a,
  ])('rejects %j', (value) => expect(() => background(value)).toThrow(TypeError));
});
