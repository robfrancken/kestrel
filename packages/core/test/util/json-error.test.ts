import { describe, expect, it } from 'vitest';

import { jsonErrorOffset } from '../../src/util/json-error';

describe('jsonErrorOffset', () => {
  it('accepts valid JSON', () => {
    for (const text of ['{}', ' [1, -2.5e3, "a\\"b", true, false, null, {"x": []}] ', '"s"', '0'])
      expect(jsonErrorOffset(text)).toBeNull();
  });

  it('finds the first character that breaks the grammar', () => {
    expect(jsonErrorOffset('{\n  "a": [\n}\n')).toBe(11);
    expect(jsonErrorOffset('{ broken')).toBe(2);
    expect(jsonErrorOffset('{"a": 1,}')).toBe(8);
    expect(jsonErrorOffset('[1 2]')).toBe(3);
    expect(jsonErrorOffset('{"a": 01}')).toBe(7);
    expect(jsonErrorOffset('{} x')).toBe(3);
    expect(jsonErrorOffset('')).toBe(0);
    expect(jsonErrorOffset('{"a": tru}')).toBe(6);
  });
});
