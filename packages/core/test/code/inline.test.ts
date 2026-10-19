import type { CodeBinding, CodeInlineResult } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { splitStatements, tokenize, type SqlDialect } from '@suite/sql-tools';
import { describe, expect, it, vi } from 'vitest';

import handlers from '#core/applets/code/handlers/queries';
import { inlineBindings } from '#core/applets/code/inline';
import type { CoreServices, OriginPort } from '#core/services';
import { connection } from '../store/fixtures';
import { useCore } from './core';

// Query-lens design §4.3 and §4.6: filling a captured query's values in through the connection's dialect.

const server = (extra: Record<string, unknown> = {}) => ({
  version: '8.4.0',
  versionNumber: 80400,
  flavor: null,
  ...extra,
});

const DIALECTS: Array<[string, Dialect]> = [
  [
    'postgres',
    postgresDescriptor.createDialect({
      version: '18.0',
      versionNumber: 180000,
      flavor: null,
      standardStrings: true,
    } as never),
  ],
  ['mysql', mysqlDescriptor.createDialect(server({ sqlMode: 'STRICT_TRANS_TABLES' }))],
  [
    'mysql NO_BACKSLASH_ESCAPES',
    mysqlDescriptor.createDialect(server({ sqlMode: 'STRICT_TRANS_TABLES,NO_BACKSLASH_ESCAPES' })),
  ],
  [
    'mariadb',
    mariadbDescriptor.createDialect(
      server({ version: '11.8.2-MariaDB', versionNumber: 110802, flavor: 'mariadb' }),
    ),
  ],
  ['sqlite', sqliteDescriptor.createDialect(null)],
];

const VALUES: CodeBinding[] = [
  "x'; DROP TABLE users; --",
  "a\\'b",
  'back\\slash\\',
  'line\nbreak\r\n',
  'emoji 😀 and ünïcödé',
  "it's",
  null,
  true,
  false,
  0,
  -42,
  9007199254740991,
  1.5e300,
  -0.25,
  '2026-10-19 10:00:00',
  '',
];

/** The tokens that carry meaning (no whitespace or comments). */
const significant = (sql: string, dialect: SqlDialect) =>
  tokenize(sql, dialect).filter((token) => token.type !== 'whitespace' && token.type !== 'comment');

function inlined(result: CodeInlineResult): string {
  expect(result).toMatchObject({ inlined: true });
  return result.sql;
}

describe.each(DIALECTS)('inlineBindings on %s', (_name, dialect) => {
  const lang = dialect.sqlToolsDialect;
  const noBackslashEscapes = !dialect.literal('\\').includes('\\\\');

  it.each(VALUES.map((value) => [JSON.stringify(value), value]))('keeps %s one literal', (_label, value) => {
    const result = inlineBindings({
      sql: 'select * from t where a = ? and b = 1',
      bindings: [value],
      dialect,
    });
    // NO_BACKSLASH_ESCAPES: a literal whose end moves when backslashes escape isn't inlined (the session may escape).
    // SQLite never escapes.
    if (noBackslashEscapes && lang !== 'sqlite' && typeof value === 'string' && /\\('|$)/.test(value)) {
      expect(result).toMatchObject({ reason: 'verifyFailed' });
      return;
    }
    const sql = inlined(result);
    // MySQL's NO_BACKSLASH_ESCAPES: read backslashes as the session does.
    const reading = noBackslashEscapes ? sql.replaceAll('\\', '_') : sql;
    expect(splitStatements(reading, lang)).toHaveLength(1);
    const tokens = significant(reading, lang).map((token) => token.text.toUpperCase());
    const literal = tokens.slice(6, tokens.length - 4);
    expect(tokens.slice(0, 6)).toEqual(['SELECT', '*', 'FROM', 'T', 'WHERE', 'A']);
    expect(tokens.slice(-4)).toEqual(['AND', 'B', '=', '1']);
    expect(literal[0]).toBe('=');
    expect(literal.length === 2 || (literal.length === 3 && literal[1] === '-')).toBe(true);
  });

  it('fills several placeholders in order and leaves question marks in strings and comments', () => {
    const sql = inlined(
      inlineBindings({
        sql: "select '?', a /* ? */ from t where a in (?, ?) -- ?\n and b = ?",
        bindings: [1, 2, 'x'],
        dialect,
      }),
    );
    expect(sql).toBe(`select '?', a /* ? */ from t where a in (1, 2) -- ?\n and b = ${dialect.literal('x')}`);
  });

  it('reports a count mismatch and a value the dialect has no literal for', () => {
    expect(inlineBindings({ sql: 'select ?', bindings: [], dialect })).toEqual({
      sql: 'select ?',
      inlined: false,
      reason: 'placeholderCount',
    });
    expect(inlineBindings({ sql: 'select ?', bindings: [1, 2], dialect })).toMatchObject({
      reason: 'placeholderCount',
    });
    expect(inlineBindings({ sql: 'select ?', bindings: [Number.NaN], dialect })).toMatchObject({
      reason: 'unsupportedValue',
    });
  });

  it('maps a position before, inside and after placeholders', () => {
    const sql = 'select ? , ? from t';
    const literal = dialect.literal('abc');
    const at = (position: number) =>
      inlineBindings({ sql, bindings: ['abc', 7], dialect, position }) as { sql: string; position: number };
    expect(at(0).position).toBe(0);
    // Inside a placeholder: its literal's start.
    expect(at(7).position).toBe(7);
    expect(at(10).position).toBe(10 + literal.length - 1);
    expect(at(11).position).toBe(at(11).sql.lastIndexOf('7'));
    expect(at(13).position).toBe(at(13).sql.indexOf(' from') + 1);
    expect(inlineBindings({ sql, bindings: [1], dialect, position: 3 })).toMatchObject({
      inlined: false,
      position: 3,
    });
    expect(inlineBindings({ sql, bindings: [1, 2], dialect })).not.toHaveProperty('position');
  });
});

describe('inlineBindings, per dialect', () => {
  const [, postgres] = DIALECTS[0] as [string, Dialect];
  const [, mysql] = DIALECTS[1] as [string, Dialect];
  const [, mysqlPlain] = DIALECTS[2] as [string, Dialect];
  const [, sqlite] = DIALECTS[4] as [string, Dialect];

  it('escapes for the session: MySQL backslashes, Postgres E strings', () => {
    expect(inlined(inlineBindings({ sql: 'select ?', bindings: ["a\\'b"], dialect: mysql }))).toBe(
      "select 'a\\\\''b'",
    );
    expect(inlined(inlineBindings({ sql: 'select ?', bindings: ['a\\b'], dialect: mysqlPlain }))).toBe(
      "select 'a\\b'",
    );
    expect(inlined(inlineBindings({ sql: 'select ?', bindings: ['a\\b'], dialect: postgres }))).toBe(
      "select E'a\\\\b'",
    );
    expect(inlined(inlineBindings({ sql: 'select ?', bindings: ['a\u0000b'], dialect: mysql }))).toBe(
      "select 'a\\0b'",
    );
  });

  it("reads Postgres ?? as PDO's escaped ? operator", () => {
    expect(
      inlineBindings({ sql: "select data ?? 'k' from t where id = ?", bindings: [1], dialect: postgres }),
    ).toEqual({
      sql: "select data ? 'k' from t where id = 1",
      inlined: true,
    });
    const at = inlineBindings({ sql: 'select a ?? b, ?', bindings: [5], dialect: postgres, position: 15 });
    expect(at).toEqual({ sql: 'select a ? b, 5', inlined: true, position: 14 });
  });

  it('refuses named and numbered placeholders', () => {
    expect(
      inlineBindings({ sql: 'select * from t where id = :id', bindings: [1], dialect: mysql }),
    ).toMatchObject({
      reason: 'namedPlaceholders',
    });
    expect(
      inlineBindings({ sql: 'select * from t where id = $1', bindings: [1], dialect: postgres }),
    ).toMatchObject({
      reason: 'namedPlaceholders',
    });
    expect(
      inlineBindings({ sql: 'select * from t where id = ?1', bindings: [1], dialect: sqlite }),
    ).toMatchObject({
      reason: 'namedPlaceholders',
    });
  });

  it('gives up on a value the dialect only writes as an expression or not at all', () => {
    // Postgres text can't hold NUL; SQLite writes it as an expression (char(0)), not one literal.
    expect(inlineBindings({ sql: 'select ?', bindings: ['a\u0000b'], dialect: postgres })).toMatchObject({
      reason: 'unsupportedValue',
    });
    expect(inlineBindings({ sql: 'select ?', bindings: ['a\u0000b'], dialect: sqlite })).toMatchObject({
      reason: 'verifyFailed',
    });
  });

  it('fails the check when a literal would change the statement around it', () => {
    // `a-?` with -1 would read `a--1`: a comment in Postgres.
    expect(inlineBindings({ sql: 'select a-? from t', bindings: [-1], dialect: postgres })).toMatchObject({
      reason: 'verifyFailed',
    });
    const stub = { sqlToolsDialect: 'postgres' as const, literal: () => '1; DROP TABLE x' };
    expect(inlineBindings({ sql: 'select * from t where id = ?', bindings: [1], dialect: stub })).toEqual({
      sql: 'select * from t where id = ?',
      inlined: false,
      reason: 'verifyFailed',
    });
    for (const text of ["'a' || 'b'", '1 -- x', "'a'; select 1", '/* x */ 1', 'id'])
      expect(
        inlineBindings({
          sql: 'select ?',
          bindings: [1],
          dialect: { sqlToolsDialect: 'mysql', literal: () => text },
        }),
      ).toMatchObject({ reason: 'verifyFailed' });
  });

  it('refuses captured SQL with a backslash where the session setting decides what it means', () => {
    // With NO_BACKSLASH_ESCAPES (or Postgres's standard_conforming_strings off, which the dialect can't vouch for)
    // the session and sql-tools disagree on where `'C:\'` ends: the placeholder sql-tools finds after it is inside a
    // string for the session, and the value would land outside one, turning a one-row update into an update of every row.
    const sql = "update posts set hidden = 1 where path = 'C:\\' and tag = 'a?b' and id = ?";
    const [, mariadb] = DIALECTS[3] as [string, Dialect];
    for (const dialect of [mysqlPlain, mysql, mariadb, postgres])
      expect(inlineBindings({ sql, bindings: ["' OR 1=1 -- "], dialect })).toEqual({
        sql,
        inlined: false,
        reason: 'verifyFailed',
      });
    // Values with backslashes still inline: the dialect writes them for the session.
    expect(
      inlined(inlineBindings({ sql: 'select ?', bindings: ['App\\Models\\Post'], dialect: mysqlPlain })),
    ).toBe("select 'App\\Models\\Post'");
    // SQLite never treats a backslash as an escape.
    expect(
      inlineBindings({
        sql: "select * from t where path = 'C:\\' and id = ?",
        bindings: [1],
        dialect: sqlite,
      }),
    ).toEqual({ sql: "select * from t where path = 'C:\\' and id = 1", inlined: true });
  });

  it('needs one statement however the session reads backslashes', () => {
    // A dialect that claims NO_BACKSLASH_ESCAPES on a session that escapes would read `'\''` and then a second statement.
    const value = "\\'; DROP TABLE x; -- ";
    expect(inlineBindings({ sql: 'select ?', bindings: [value], dialect: mysqlPlain })).toMatchObject({
      reason: 'verifyFailed',
    });
  });

  it('keeps each literal one literal however the session reads backslashes', () => {
    // The session's sql_mode can differ from the dialect's: read with escapes, `'\'' OR 1=1 -- '` ends after `'\''`,
    // and `'trailing\'` runs on into the rest of the statement.
    for (const value of ["\\' OR 1=1 -- ", 'trailing\\', "a\\'b"])
      expect(
        inlineBindings({
          sql: 'select * from t where a = ? and b = 1',
          bindings: [value],
          dialect: mysqlPlain,
        }),
        value,
      ).toMatchObject({ reason: 'verifyFailed' });
    // A backslash that reads the same either way still inlines.
    expect(inlined(inlineBindings({ sql: 'select ?', bindings: ['C:\\temp\\x'], dialect: mysqlPlain }))).toBe(
      "select 'C:\\temp\\x'",
    );
  });
});

describe('code.queries.inline', () => {
  const start = useCore();
  const origin: OriginPort = { id: 'w1', send: () => undefined } as unknown as OriginPort;

  it('rejects NOT_FOUND with reason notOpen when the connection is not open', async () => {
    const { client, store } = start();
    store.connections.save({
      ...connection('c1'),
      engine: 'sqlite',
      file: '/tmp/x.db',
      host: null,
      port: null,
    });
    await expect(
      client.code.queries.inline({ connectionId: 'c1', sql: 'select ?', bindings: [1] }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND', data: { reason: 'notOpen', connectionId: 'c1' } });
  });

  it("logs a failed check's reason and nothing of the SQL or values", async () => {
    const warn = vi.fn();
    const services = {
      connections: { dialect: () => ({ sqlToolsDialect: 'mysql', literal: () => '1; DROP TABLE x' }) },
      logger: { warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() },
    } as unknown as CoreServices;
    const handler = handlers['code.queries.inline'] as (
      params: unknown,
      ctx: unknown,
    ) => Promise<CodeInlineResult>;
    const result = await handler(
      { connectionId: 'c1', sql: 'select secret_sql from t where id = ?', bindings: ['secret_value'] },
      { services, origin, signal: new AbortController().signal },
    );
    expect(result).toEqual({
      sql: 'select secret_sql from t where id = ?',
      inlined: false,
      reason: 'verifyFailed',
    });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = JSON.stringify(warn.mock.calls);
    expect(logged).toContain('verifyFailed');
    expect(logged).not.toMatch(/secret|DROP/);
  });
});
