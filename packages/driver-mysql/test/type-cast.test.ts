import { describe, expect, it } from 'vitest';

import { rawTypeCast } from '../src/type-cast';

// The typeCast hands every cell to values.ts as raw bytes: mysql2 never parses numbers, dates or JSON itself.

describe('rawTypeCast', () => {
  it('reads every field as a buffer and never as a string or geometry', () => {
    const calls: string[] = [];
    const bytes = Buffer.from('2026-09-30');
    const value: unknown = rawTypeCast(
      {
        type: 'DATE',
        length: 10,
        db: 'd',
        table: 't',
        name: 'c',
        string: () => {
          calls.push('string');
          return '';
        },
        buffer: () => {
          calls.push('buffer');
          return bytes;
        },
        geometry: () => {
          calls.push('geometry');
          return null;
        },
      },
      () => {
        calls.push('next');
        return null;
      },
    );
    expect(value).toBe(bytes);
    expect(calls).toEqual(['buffer']);
  });

  it('keeps NULL as null', () => {
    const value: unknown = rawTypeCast(
      {
        type: 'LONG',
        length: 11,
        db: 'd',
        table: 't',
        name: 'c',
        string: () => null,
        buffer: () => null,
        geometry: () => null,
      },
      () => undefined,
    );
    expect(value).toBeNull();
  });
});
