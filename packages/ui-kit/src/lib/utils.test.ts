import { describe, expect, it } from 'vitest';

import { cn } from './utils';

describe('cn', () => {
  it('joins classes, skips falsy ones, and lets the later Tailwind class win', () => {
    expect(cn('px-2', false, undefined, 'font-medium')).toBe('px-2 font-medium');
    expect(cn('h-8 px-2', 'h-12')).toBe('px-2 h-12');
  });

  // Design-language design §2.1: the type scale's own steps are font sizes, not colours, so a text colour from the
  // ladder (text-text-2) doesn't replace them, and a later size does.
  it.each(['caption', 'data', 'title', 'palette', 'screen'])('knows text-%s is a font size', (step) => {
    expect(cn(`text-${step}`, 'text-text-2')).toBe(`text-${step} text-text-2`);
    expect(cn(`text-${step}`, 'text-sm')).toBe('text-sm');
  });
});
