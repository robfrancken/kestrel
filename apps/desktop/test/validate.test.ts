import { describe, expect, it } from 'vitest';

import { background, openFileOptions } from '../src/shared/validate';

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

// The open dialog's default folder (database 1.x §6.2): an absolute path in a form some OS uses, nothing else.
describe('openFileOptions defaultPath', () => {
  it('accepts absolute POSIX, drive-letter and UNC paths', () => {
    for (const defaultPath of [
      '/Users/dev/project/queries',
      'C:\\Users\\dev',
      'c:/Users/dev',
      '\\\\server\\share\\q',
    ])
      expect(openFileOptions({ defaultPath, multiple: true })).toEqual({ defaultPath, multiple: true });
  });

  it('refuses a non-string, empty, relative, NUL-bearing or over-long path', () => {
    for (const defaultPath of [
      42,
      null,
      '',
      'queries',
      './queries',
      '~/queries',
      'C:queries',
      '/a\0b',
      `/${'a'.repeat(4096)}`,
    ])
      expect(() => openFileOptions({ defaultPath }), String(defaultPath)).toThrow(TypeError);
  });
});
