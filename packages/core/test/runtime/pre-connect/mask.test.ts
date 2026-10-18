import { describe, expect, it } from 'vitest';

import { maskSecrets } from '#core/runtime/pre-connect/mask';

// Database 1.x §7.4 row 9: masking a pre-connect command's secrets in what else it wrote.

describe('maskSecrets', () => {
  it('masks every occurrence', () => {
    expect(maskSecrets('a tok b tok', ['tok'])).toBe('a *** b ***');
  });

  it('masks secrets that overlap, touch or contain each other as one ***', () => {
    expect(maskSecrets('x abc-def-ghi y', ['abc-def', 'def-ghi'])).toBe('x *** y');
    expect(maskSecrets('x abcdef y', ['abc', 'def'])).toBe('x *** y');
    expect(maskSecrets('x xx-ab-yy y', ['ab', 'xx-ab-yy'])).toBe('x *** y');
  });

  it('masks overlapping occurrences of one secret', () => {
    expect(maskSecrets('-aaa-', ['aa'])).toBe('-***-');
  });

  it('masks at the start and the end', () => {
    expect(maskSecrets('tok mid tok', ['tok'])).toBe('*** mid ***');
    expect(maskSecrets('tok', ['tok'])).toBe('***');
  });

  it('masks the first characters, merged with a match that starts or ends among them', () => {
    expect(maskSecrets('cdef tok', ['tok'], 3)).toBe('***f ***');
    expect(maskSecrets('cd tok x', ['tok'], 4)).toBe('*** x');
    expect(maskSecrets('abc', [], 10)).toBe('***');
    expect(maskSecrets('', [], 3)).toBe('');
    expect(maskSecrets('abc', ['x'], 0)).toBe('abc');
  });

  it('masks the last characters, merged with a match that starts among them, and both ends together', () => {
    expect(maskSecrets('tok abcd', ['tok'], 0, 3)).toBe('*** a***');
    expect(maskSecrets('x tok cd', ['tok'], 0, 4)).toBe('x ***');
    expect(maskSecrets('abc', [], 0, 10)).toBe('***');
    expect(maskSecrets('', [], 0, 3)).toBe('');
    expect(maskSecrets('ab mid cd', [], 2, 2)).toBe('*** mid ***');
    expect(maskSecrets('abcd', [], 3, 3)).toBe('***');
  });

  it('ignores empty secrets and leaves text without any as it is', () => {
    expect(maskSecrets('plain text', ['', 'absent'])).toBe('plain text');
    expect(maskSecrets('', ['tok'])).toBe('');
  });
});
