import { describe, expect, it } from 'vitest';

import { ftsPhrase } from '../../src/store/sqlite/fts';

describe('ftsPhrase', () => {
  it('quotes the text as one phrase, doubling double quotes', () => {
    expect(ftsPhrase('select users')).toBe('"select users"');
    expect(ftsPhrase('a "b" c')).toBe('"a ""b"" c"');
    expect(ftsPhrase('NEAR(a b) OR c* -d ^e f:g')).toBe('"NEAR(a b) OR c* -d ^e f:g"');
  });

  it('returns null for text too short for trigram matching', () => {
    expect(ftsPhrase('')).toBeNull();
    expect(ftsPhrase('ab')).toBeNull();
    expect(ftsPhrase('é1')).toBeNull();
    expect(ftsPhrase('abc')).toBe('"abc"');
  });
});
