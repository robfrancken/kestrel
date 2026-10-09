import { describe, expect, it } from 'vitest';

import { formatSql, quoteIdentifier, type SqlDialect } from '../index';

// The API pins live in api.test.ts.

const options = { keywordCase: 'upper', indent: '  ' } as const;
const invalid = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return null;
};

describe('formatSql', () => {
  it('formats with the requested keyword case and indent', () => {
    expect(
      formatSql('select a, b from t where a = 1', 'postgres', { keywordCase: 'upper', indent: '    ' }),
    ).toBe('SELECT\n    a,\n    b\nFROM\n    t\nWHERE\n    a = 1');
    expect(formatSql('SELECT a FROM t', 'mysql', { keywordCase: 'lower', indent: '\t' })).toBe(
      'select\n\ta\nfrom\n\tt',
    );
  });

  it('keeps comments', () => {
    expect(formatSql('-- why\nSELECT 1', 'sqlite', { keywordCase: 'preserve', indent: '  ' })).toContain(
      '-- why',
    );
  });

  it('throws INVALID_INPUT, without echoing the SQL, when it cannot parse', () => {
    let error: unknown;
    try {
      formatSql("SELECT 'unterminated", 'postgres', { keywordCase: 'upper', indent: '  ' });
    } catch (caught) {
      error = caught;
    }
    expect(error).toMatchObject({ code: 'INVALID_INPUT' });
    expect(JSON.stringify(error)).not.toContain('unterminated');
  });
});

describe('formatSql per dialect', () => {
  it.each<[SqlDialect, string, string]>([
    [
      'postgres',
      "select E'a\\'b', $$x;y$$, $t$z$t$, a::int from t",
      "SELECT\n  E'a\\'b',\n  $$x;y$$,\n  $t$z$t$,\n  a::int\nFROM\n  t",
    ],
    ['mysql', 'select `a`, @x from t # note', 'SELECT\n  `a`,\n  @x\nFROM\n  t # note'],
    ['mariadb', 'select `a` from t', 'SELECT\n  `a`\nFROM\n  t'],
    [
      'sqlite',
      'select [a b], ?1, :name, @v, $w from t',
      'SELECT\n  [a b],\n  ?1,\n  :name,\n  @v,\n  $w\nFROM\n  t',
    ],
    [
      'generic',
      'select a from t where b = :name and c = ?',
      'SELECT\n  a\nFROM\n  t\nWHERE\n  b = :name\n  AND c = ?',
    ],
  ])('%s', (dialect, sql, expected) => {
    expect(formatSql(sql, dialect, options)).toBe(expected);
  });

  it('keeps every comment', () => {
    const sql = '-- one\nSELECT a, /* two */ b -- three\nFROM t /* four\n   lines */ WHERE c = 1 -- five';
    const formatted = formatSql(sql, 'postgres', options);
    for (const comment of ['-- one', '/* two */', '-- three', '/* four', 'lines */', '-- five']) {
      expect(formatted).toContain(comment);
    }
  });

  // sql-formatter splits a DELIMITER script's `//` into `/ /`, which ends the script's statements somewhere else.
  // Returning that would change the SQL, so formatSql refuses instead.
  it.each<[SqlDialect, string]>([['mysql', 'DELIMITER //\nSELECT 1//\nDELIMITER ;']])(
    'throws INVALID_INPUT rather than change the SQL (%s: %j)',
    (dialect, sql) => {
      expect(invalid(() => formatSql(sql, dialect, options))).toMatchObject({ code: 'INVALID_INPUT' });
    },
  );
});

describe('quoteIdentifier', () => {
  it.each([
    ['users', 'postgres', '"users"'],
    ['we"ird', 'postgres', '"we""ird"'],
    ['users', 'sqlite', '"users"'],
    ['users', 'generic', '"users"'],
    ['us`ers', 'mysql', '`us``ers`'],
    ['users', 'mariadb', '`users`'],
  ] as const)('quotes %s for %s', (name, dialect, expected) => {
    expect(quoteIdentifier(name, dialect)).toBe(expected);
  });

  // Always quoted, as spec 02 §7.5 requires of generated SQL; callers that want bare names decide that themselves.
  it.each([
    ['MixedCase', 'postgres', '"MixedCase"'],
    ['select', 'postgres', '"select"'],
    ['order', 'mysql', '`order`'],
    ['ünï "x"', 'sqlite', '"ünï ""x"""'],
    ['', 'generic', '""'],
  ] as const)('quotes %j for %s', (name, dialect, expected) => {
    expect(quoteIdentifier(name, dialect)).toBe(expected);
  });

  it('refuses a name with a NUL character', () => {
    expect(invalid(() => quoteIdentifier('a\u0000b', 'postgres'))).toMatchObject({ code: 'INVALID_INPUT' });
  });
});
