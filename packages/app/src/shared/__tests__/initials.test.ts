import { describe, expect, it } from 'vitest';

import { initialsOf } from '../initials';

// An avatar's initials (the hunt of 2026-11-17): from a known name only, never from a word such as "You".
describe('initialsOf', () => {
  it('takes the first letters of two words, or the first two of one, in capitals', () => {
    expect(initialsOf('Claude Code')).toBe('CC');
    expect(initialsOf('  ana   lima  ')).toBe('AL');
    expect(initialsOf('Claude')).toBe('CL');
    expect(initialsOf('Élodie Durand')).toBe('ÉD');
  });

  it('keeps a letter outside the basic plane whole, and gives null for a name with none', () => {
    expect(initialsOf('𝒜da Byron')).toBe('𝒜B');
    expect(initialsOf('   ')).toBeNull();
  });
});
