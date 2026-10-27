import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { describe, expect, it } from 'vitest';

import { summarize } from '#core/runtime/safety';
import {
  CHECK_PATTERNS,
  checkSql,
  newSecrets,
  setterSql,
  updateSql,
  type CloneSecrets,
} from '#core/snapshots/masking/sql';

// Capture and snapshot design §13.2–§13.3 and the #352 note (WP 13.19c): each masking function as SQL per dialect,
// which the core builds (never SQL from the project file). A NULL stays NULL. The clone's salt and date shift live in
// session variables that one statement sets: the plan and the gate see it with placeholders, so neither the renderer
// nor the gate's confirmation ever holds them, and every other statement is the same text shown and run. Each
// masked column is checked afterwards against its function's output pattern.

const DIALECTS = [
  ['postgres', postgresDescriptor.createDialect(null)],
  ['mysql', mysqlDescriptor.createDialect({ version: '8.4.0', versionNumber: 80400, flavor: null })],
  [
    'mariadb',
    mariadbDescriptor.createDialect({ version: '11.8.2-MariaDB', versionNumber: 110802, flavor: 'mariadb' }),
  ],
] as const;

const SECRETS: CloneSecrets = { salt: '0123456789abcdef0123456789abcdef', shift: -42 };
const kind = (sql: string, dialect: (typeof DIALECTS)[number][1]) => {
  const statements = summarize(sql, dialect.sqlToolsDialect);
  expect(statements, sql).toHaveLength(1);
  return statements[0]!.classification.kind;
};

describe.each(DIALECTS)('masking SQL on %s', (engine, dialect) => {
  const table = engine === 'postgres' ? '"public"."users"' : '`shop__masking_1`.`users`';
  const masked = [
    { column: 'email', fn: 'email', type: 'varchar' },
    { column: 'full_name', fn: 'name', type: 'varchar' },
    { column: 'phone', fn: 'phone', type: 'varchar' },
    { column: 'iban', fn: 'hash', type: 'varchar' },
    { column: 'notes', fn: 'text', type: 'text' },
    { column: 'born', fn: 'date', type: 'date' },
    { column: 'ip', fn: 'ip', type: 'varchar' },
    { column: 'remember_token', fn: 'null', type: 'varchar' },
    { column: 'we"ird`', fn: 'text', type: 'varchar' },
  ] as const;

  it('sets the salt and shift in one session statement, shown with placeholders', () => {
    const shown = setterSql(engine, null);
    const run = setterSql(engine, SECRETS);
    expect(shown).not.toContain(SECRETS.salt);
    expect(shown).toContain('<salt>');
    expect(run).toContain(SECRETS.salt);
    expect(run).toContain('-42');
    expect(run.replace(SECRETS.salt, '<salt>').replace('-42', '<shift>')).toBe(shown);
    expect(kind(shown, dialect)).toBe('session');
    expect(kind(run, dialect)).toBe('session');
  });

  it('masks every column of a table in one UPDATE, keeping NULL, with no secret in its text', () => {
    const sql = updateSql(engine, dialect, table, [...masked]);
    expect(kind(sql, dialect)).toBe('write');
    expect(sql).not.toContain(SECRETS.salt);
    for (const { column } of masked) expect(sql).toContain(dialect.quoteIdentifier(column));
    expect(sql).toContain(`${dialect.quoteIdentifier('remember_token')} = NULL`);
    expect(sql).toMatch(/CASE WHEN .* IS NULL THEN NULL ELSE/);
    expect(sql).toContain(
      engine === 'postgres' ? "current_setting('suite.masking_salt')" : '@suite_masking_salt',
    );
    expect(sql).toContain("'@example.test'");
    expect(sql).toContain("'[masked]'");
  });

  it('shifts dates and timestamps by the clone’s days', () => {
    const date = updateSql(engine, dialect, table, [{ column: 'born', fn: 'date', type: 'date' }]);
    const stamp = updateSql(engine, dialect, table, [
      {
        column: 'at',
        fn: 'date',
        type: engine === 'postgres' ? 'timestamp with time zone' : 'datetime',
      },
    ]);
    if (engine === 'postgres') {
      expect(date).toContain("+ current_setting('suite.masking_shift')::int");
      expect(stamp).toContain("make_interval(days => current_setting('suite.masking_shift')::int)");
    } else {
      expect(date).toContain('+ INTERVAL @suite_masking_shift DAY');
      expect(stamp).toContain('+ INTERVAL @suite_masking_shift DAY');
    }
  });

  it('hashes MySQL values as bytes, so no collation stands between the salt and the value', () => {
    const sql = updateSql(engine, dialect, table, [{ column: 'email', fn: 'email', type: 'varchar' }]);
    if (engine === 'postgres') expect(sql).not.toContain('BINARY');
    else expect(sql).toContain('CONCAT(CAST(@suite_masking_salt AS BINARY), CAST(`email` AS BINARY))');
  });

  it('writes a secret of another type as a constant of that type, and checks it is', () => {
    const types =
      engine === 'postgres'
        ? { number: 'integer', binary: 'bytea', flag: 'boolean', id: 'uuid' }
        : { number: 'int', binary: 'blob', flag: 'tinyint', id: 'char' };
    const constants = [
      { column: 'pin', fn: 'text', type: types.number },
      { column: 'salt', fn: 'text', type: types.binary },
      { column: 'secret_flag', fn: 'text', type: types.flag },
      { column: 'api_token', fn: 'text', type: types.id },
    ] as const;
    const sql = updateSql(engine, dialect, table, [...constants]);
    expect(sql).toContain(
      `${dialect.quoteIdentifier('pin')} = CASE WHEN ${dialect.quoteIdentifier('pin')} IS NULL THEN NULL ELSE 0 END`,
    );
    expect(sql).not.toMatch(
      /"pin" = CASE .* '\[masked\]'|`pin` = CASE WHEN `pin` IS NULL THEN NULL ELSE '\[masked\]'/,
    );
    for (const column of constants) {
      const check = checkSql(engine, dialect, table, column);
      expect(kind(check!, dialect)).toBe('read');
    }
    expect(checkSql(engine, dialect, table, constants[0])).toContain('= 0');
  });

  it('checks each masked column with one read, none for a date or a kept one', () => {
    for (const column of masked.filter((m) => m.fn !== 'date')) {
      const sql = checkSql(engine, dialect, table, column);
      expect(sql, column.column).not.toBeNull();
      expect(kind(sql!, dialect)).toBe('read');
      expect(sql).toMatch(/^SELECT count\(\*\) FROM /);
    }
    expect(checkSql(engine, dialect, table, { column: 'born', fn: 'date', type: 'date' })).toBeNull();
    expect(checkSql(engine, dialect, table, { column: 'x', fn: 'keep', type: 'varchar' })).toBeNull();
  });
});

describe('the masking functions’ output', () => {
  it('matches the pattern each column is checked against', () => {
    const hex = 'c0ffee0123456789abcdef0123456789';
    const samples: Record<keyof typeof CHECK_PATTERNS, string[]> = {
      email: [`user-${hex.slice(0, 12)}@example.test`],
      name: [`Person ${hex.slice(0, 12)}`],
      phone: ['+1 555 0107', '+1 555 0199'],
      hash: [hex.slice(0, 16)],
      ip: ['192.0.2.0', '192.0.2.255', '192.0.2.7/32'],
    };
    for (const [fn, outputs] of Object.entries(samples))
      for (const output of outputs)
        expect(new RegExp(CHECK_PATTERNS[fn as keyof typeof CHECK_PATTERNS]).test(output), output).toBe(true);
    expect(new RegExp(CHECK_PATTERNS.email).test('alice@example.com')).toBe(false);
    expect(new RegExp(CHECK_PATTERNS.phone).test('+44 20 7946 0000')).toBe(false);
  });
});

describe('a clone’s secrets', () => {
  it('are a 128-bit salt and a shift of 1 to 365 days either way', () => {
    for (let n = 0; n < 50; n++) {
      const { salt, shift } = newSecrets();
      expect(salt).toMatch(/^[0-9a-f]{32}$/);
      expect(Number.isInteger(shift)).toBe(true);
      expect(Math.abs(shift)).toBeGreaterThanOrEqual(1);
      expect(Math.abs(shift)).toBeLessThanOrEqual(365);
    }
  });
});
