import { inspect } from 'node:util';

import { describe, expect, it } from 'vitest';

import { createSecretBox } from '../composables/secrets';

// The tab's secret box (WP 5.11 plan §2.6): passwords in plain memory, never reactive, never serialised.

describe('createSecretBox', () => {
  it('keeps a value under an id until it is dropped or cleared', () => {
    const box = createSecretBox();
    const one = box.put('first-Password');
    const two = box.put('second-Password');
    expect(one).not.toBe(two);
    expect(box.get(one)).toBe('first-Password');
    box.drop(one);
    expect(box.get(one)).toBeUndefined();
    expect(box.size).toBe(1);
    box.clear();
    expect(box.get(two)).toBeUndefined();
    expect(box.size).toBe(0);
  });

  it('never shows a value when serialised or printed', () => {
    const box = createSecretBox();
    box.put('Tr0ub4dor&3');
    expect(JSON.stringify(box)).not.toContain('Tr0ub4dor');
    expect(JSON.stringify({ box })).not.toContain('Tr0ub4dor');
    expect(inspect(box, { depth: 5, showHidden: true })).not.toContain('Tr0ub4dor');
  });
});
