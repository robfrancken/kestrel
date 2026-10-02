import { describe, expect, it } from 'vitest';

import { formatSql, quoteIdentifier } from '../index';

// Tests of the WP 0.2 implementations. WP 1.4 owns this package and may rewrite them; the API pins live in api.test.ts.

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
});
