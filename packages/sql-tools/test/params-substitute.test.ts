import { describe, expect, it } from 'vitest';

import { findParameters, substituteParameters } from '../src/params';
import { splitStatements } from '../src/split';

// substituteParameters (WP 5.13): rewrites one statement's parameters and maps offsets in the result back to it.

describe('substituteParameters', () => {
  it('replaces each parameter and maps offsets back', () => {
    const sql = 'SELECT :customer_id, 1/0';
    const [statement] = splitStatements(sql, 'postgres');
    if (!statement) throw new Error('no statement');
    const done = substituteParameters(statement, findParameters(sql, 'postgres'), () => '$1');
    expect(done.sql).toBe('SELECT $1, 1/0');
    expect(done.originalOffset(11)).toBe(21); // the 1/0
    expect(done.originalOffset(8)).toBe(7); // inside $1: the parameter's start
    expect(done.originalOffset(9)).toBe(19); // the comma after it
    expect(done.originalOffset(3)).toBe(3);
  });

  it('numbers within the statement, and ignores parameters outside it', () => {
    const sql = 'SELECT :a; SELECT :b, :c';
    const statements = splitStatements(sql, 'postgres');
    const found = findParameters(sql, 'postgres');
    const second = statements[1];
    if (!second) throw new Error('no second statement');
    const seen: [string, number][] = [];
    const done = substituteParameters(second, found, (p, index) => {
      seen.push([p.text, index]);
      return `$${index + 1}`;
    });
    expect(seen).toEqual([
      [':b', 0],
      [':c', 1],
    ]);
    expect(done.sql).toBe('SELECT $1, $2');
    expect(done.originalOffset(11)).toBe(11); // $2 starts where :c did: :b and $1 are both two characters
  });

  it('maps offsets past a longer replacement', () => {
    const sql = 'SELECT ?, x';
    const [statement] = splitStatements(sql, 'mysql');
    if (!statement) throw new Error('no statement');
    const done = substituteParameters(statement, findParameters(sql, 'mysql'), () => "'Ada'");
    expect(done.sql).toBe("SELECT 'Ada', x");
    expect(done.originalOffset(14)).toBe(10); // the x
    expect(done.originalOffset(9)).toBe(7);
  });

  it('leaves a statement without parameters as it is', () => {
    const sql = 'SELECT 1';
    const [statement] = splitStatements(sql, 'sqlite');
    if (!statement) throw new Error('no statement');
    const done = substituteParameters(statement, [], () => 'never');
    expect(done.sql).toBe(sql);
    for (const offset of [0, 4, 8]) expect(done.originalOffset(offset)).toBe(offset);
  });
});
