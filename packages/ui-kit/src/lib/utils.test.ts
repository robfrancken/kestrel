import { describe, expect, it } from 'vitest';

import { cn } from './utils';

describe('cn', () => {
  it('joins classes, skips falsy ones, and lets the later Tailwind class win', () => {
    expect(cn('px-2', false, undefined, 'font-medium')).toBe('px-2 font-medium');
    expect(cn('h-8 px-2', 'h-12')).toBe('px-2 h-12');
  });
});
