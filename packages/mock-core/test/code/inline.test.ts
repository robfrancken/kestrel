import { tokenize } from '@suite/sql-tools';
import { describe, expect, it } from 'vitest';

import { inlineBindings } from '#mock-core/applets/code/inline';
import { setup, open, CONNECTION_IDS } from '../helpers';

// The mock's inliner (query-lens design §4.3; C7 Task 3): C6b's reasons and verification, with the mock's literal().

const inline = (
  sql: string,
  bindings: Parameters<typeof inlineBindings>[0]['bindings'],
  engine: Parameters<typeof inlineBindings>[0]['engine'] = 'postgres',
  position?: number,
) => inlineBindings({ sql, bindings, engine, position });

describe('inlineBindings', () => {
  it('fills each placeholder with the dialect’s literal', () => {
    expect(inline('select ? as a, ? as b', [1, "it's"], 'sqlite')).toEqual({
      sql: "select 1 as a, 'it''s' as b",
      inlined: true,
    });
    expect(inline('select * from t where a = ? and b = ? and c = ?', [null, true, -5])).toEqual({
      sql: 'select * from t where a = NULL and b = TRUE and c = -5',
      inlined: true,
    });
    expect(inline('select ?, ?', [false, 1.5e300], 'mysql').sql).toBe('select 0, 1.5e+300');
  });

  it('keeps a stored value inside one literal', () => {
    const hostile = "x'; DROP TABLE users; --";
    for (const engine of ['postgres', 'mysql', 'mariadb', 'sqlite'] as const) {
      const result = inline('select * from t where a = ?', [hostile], engine);
      expect(result.inlined, engine).toBe(true);
      const strings = tokenize(result.sql, engine).filter((t) => t.type === 'string');
      expect(strings, engine).toHaveLength(1);
    }
    expect(inline('select ?', ["a\\'b"], 'mysql')).toEqual({ sql: "select 'a\\\\''b'", inlined: true });
    expect(inline('select ?', ['line\nbreak'], 'sqlite')).toEqual({
      sql: "select 'line\nbreak'",
      inlined: true,
    });
    expect(inline('select ?', ['🦅 ünïcode'], 'postgres').sql).toBe("select '🦅 ünïcode'");
  });

  it('refuses NUL on Postgres, and non-finite numbers, as unsupportedValue', () => {
    expect(inline('select ?', ['a\0b'])).toMatchObject({ inlined: false, reason: 'unsupportedValue' });
    expect(inline('select ?', ['a\0b'], 'mysql')).toMatchObject({ inlined: true });
    expect(inline('select ?', [Number.NaN])).toMatchObject({ inlined: false, reason: 'unsupportedValue' });
  });

  it('turns Postgres’s ?? escape into the ? operator', () => {
    expect(inline("select data ?? 'k' from t where id = ?", [3])).toEqual({
      sql: "select data ? 'k' from t where id = 3",
      inlined: true,
    });
  });

  it('refuses named and numbered placeholders, and a count mismatch, with the original SQL', () => {
    expect(inline('select * from t where id = :id', [1], 'sqlite')).toEqual({
      sql: 'select * from t where id = :id',
      inlined: false,
      reason: 'namedPlaceholders',
    });
    expect(inline('select * from t where id = :id', [1], 'mysql')).toMatchObject({
      reason: 'namedPlaceholders',
    });
    expect(inline('select $1', [1])).toMatchObject({ reason: 'namedPlaceholders' });
    expect(inline('select ?1', [1], 'sqlite')).toMatchObject({ reason: 'namedPlaceholders' });
    expect(inline('select x::int from t where id = ?', [1])).toMatchObject({ inlined: true });
    expect(inline('select ?, ?', [1])).toEqual({
      sql: 'select ?, ?',
      inlined: false,
      reason: 'placeholderCount',
    });
  });

  it('refuses what verification can’t confirm: two statements, or a literal that merges with its neighbour', () => {
    expect(inline('select ?; select 1', [1])).toMatchObject({ inlined: false, reason: 'verifyFailed' });
    // `1` before `e5` reads as the number 1e5: the identifier is gone.
    expect(inline('select ?e5', [1])).toMatchObject({ inlined: false, reason: 'verifyFailed' });
  });

  it('maps a position through the replacements', () => {
    const sql = 'select ? from t where x = ?';
    const at = (position: number) => inline(sql, ['abc', 1], 'postgres', position);
    expect(at(0)).toMatchObject({ inlined: true, position: 0 });
    expect(at(7)).toMatchObject({ position: 7 }); // inside the first placeholder: the literal's start
    expect(at(9)).toMatchObject({ position: 13 }); // after it: shifted by 4
    expect(inline('select ?, ?', [1], 'postgres', 9)).toMatchObject({ inlined: false, position: 9 });
    expect(inline('select ?', [1])).not.toHaveProperty('position');
  });
});

describe('code.queries.inline', () => {
  it('needs the connection open, then uses its engine', async () => {
    const { core, close } = setup();
    await expect(
      core.code.queries.inline({ connectionId: CONNECTION_IDS.localSqlite, sql: 'select ?', bindings: [1] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notOpen' } });
    await open(core, CONNECTION_IDS.stagingShop);
    expect(
      await core.code.queries.inline({
        connectionId: CONNECTION_IDS.stagingShop,
        sql: 'select ?',
        bindings: ['a\\b'],
      }),
    ).toEqual({ sql: "select 'a\\\\b'", inlined: true });
    close();
  });
});
