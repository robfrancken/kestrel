import { describe, expect, it } from 'vitest';

import { enumTone } from '../composables/enum-tone';

// UI-21 (board NebTable): an enum column's values show as status badges, toned by what the word says.

describe('enumTone', () => {
  it.each([
    ['shipped', 'success'],
    ['Delivered', 'success'],
    ['pending', 'warning'],
    ['processing', 'warning'],
    ['paid', 'info'],
    ['cancelled', 'danger'],
    ['FAILED', 'danger'],
    ['refunded', 'neutral'],
    ['small', 'neutral'],
  ] as const)('reads %s as %s', (value, tone) => {
    expect(enumTone(value)).toBe(tone);
  });
});
