import { describe, expect, it } from 'vitest';

import { reviewStatements } from '../composables/statements';

// Deploy Phase 2 plan §3.8: the hand-off's SQL is the plan's statements joined with `;\n`, and each flag names a
// statement by its index. The review splits the SQL back into statements and marks the flagged ones.

const SQL = 'create table orders (id int)' + ';\n' + 'drop table legacy_carts' + ';\n' + 'truncate sessions';

describe('reviewStatements', () => {
  it('splits the SQL into statements and puts each flag on its statement', () => {
    expect(
      reviewStatements(
        SQL,
        [
          { statement: 1, reason: 'drop' },
          { statement: 2, reason: 'truncate' },
          { statement: 1, reason: 'drop' },
        ],
        'mysql',
      ),
    ).toEqual([
      { index: 0, text: 'create table orders (id int)', reasons: [] },
      { index: 1, text: 'drop table legacy_carts', reasons: ['drop'] },
      { index: 2, text: 'truncate sessions', reasons: ['truncate'] },
    ]);
  });

  it('ignores a flag past the last statement', () => {
    expect(
      reviewStatements(SQL, [{ statement: 3, reason: 'drop' }], 'mysql').flatMap((s) => s.reasons),
    ).toEqual([]);
  });

  it('keeps a semicolon inside a string in its statement', () => {
    const statements = reviewStatements(
      "insert into notes values ('a;\nb')" + ';\n' + 'delete from notes',
      [],
      'mysql',
    );
    expect(statements.map((s) => s.text)).toEqual([
      "insert into notes values ('a;\nb')",
      'delete from notes',
    ]);
  });

  it('has no statements for SQL that is only space', () => {
    expect(reviewStatements(' \n', [], 'generic')).toEqual([]);
  });
});
