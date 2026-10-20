import { execFileSync } from 'node:child_process';

import { describe, expect, it } from 'vitest';

import { shellQuote } from '#core/util/shell-quote';

const posix = process.platform !== 'win32';

describe('shellQuote', () => {
  it('single-quotes a word, closing and reopening around each quote', () => {
    expect(shellQuote('main')).toBe("'main'");
    expect(shellQuote('')).toBe("''");
    expect(shellQuote("it's")).toBe("'it'\\''s'");
  });

  it('refuses NUL, which no shell word can hold', () => {
    expect(() => shellQuote('a\0b')).toThrow(/NUL/);
  });

  it.runIf(posix)('reads back byte for byte in sh, with nothing expanded', () => {
    for (const value of ["'; rm -rf / #", '$(id)', '`id`', '$HOME', 'a\nb', '*', '-n', 'é ✓', '\\', '"']) {
      const echoed = execFileSync('sh', ['-c', `printf '%s' ${shellQuote(value)}`], { encoding: 'utf8' });
      expect(echoed, value).toBe(value);
    }
  });
});
