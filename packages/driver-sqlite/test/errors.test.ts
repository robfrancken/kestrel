import { describe, expect, it } from 'vitest';

import { LOCKED_HINT, openError, positionOf, queryError } from '../src/errors';

// SQLite errors → SuiteError (WP 1.3 item 6).

describe('openError', () => {
  it('maps SQLITE_CANTOPEN on a missing file to NOT_FOUND', () => {
    const error = openError(
      { sqliteCode: 'SQLITE_CANTOPEN', message: 'unable to open database file', missing: true },
      '/x.db',
    );
    expect(error).toMatchObject({ code: 'NOT_FOUND', engineCode: 'SQLITE_CANTOPEN' });
    expect(error.message).toContain('/x.db');
  });

  it('maps SQLITE_CANTOPEN on a file that exists to IO_ERROR', () => {
    expect(
      openError(
        { sqliteCode: 'SQLITE_CANTOPEN', message: 'unable to open database file', missing: false },
        '/x.db',
      ),
    ).toMatchObject({ code: 'IO_ERROR', engineCode: 'SQLITE_CANTOPEN' });
  });

  it('maps a file that is not a database to IO_ERROR', () => {
    expect(
      openError({ sqliteCode: 'SQLITE_NOTADB', message: 'file is not a database', missing: false }, '/x.db'),
    ).toMatchObject({ code: 'IO_ERROR' });
  });
});

describe('queryError', () => {
  it.each(['SQLITE_BUSY', 'SQLITE_BUSY_SNAPSHOT', 'SQLITE_LOCKED', 'SQLITE_LOCKED_SHAREDCACHE'])(
    'maps %s to QUERY_ERROR with the locked hint',
    (sqliteCode) => {
      expect(
        queryError({ sqliteCode, message: 'database is locked' }, 'INSERT INTO t VALUES (1)'),
      ).toMatchObject({
        code: 'QUERY_ERROR',
        engineCode: sqliteCode,
        hint: LOCKED_HINT,
      });
    },
  );

  // Hunt 8 F10: a query tab's open transaction locks the file as surely as another program does.
  it('names an open transaction in a query tab as a cause of the lock, not only another process', () => {
    expect(LOCKED_HINT).toMatch(/query tab with an open transaction/);
    expect(LOCKED_HINT).not.toMatch(/another process/);
  });

  it.each(['SQLITE_READONLY', 'SQLITE_READONLY_DBMOVED'])('maps %s to READ_ONLY_VIOLATION', (sqliteCode) => {
    expect(
      queryError({ sqliteCode, message: 'attempt to write a readonly database' }, 'DELETE FROM t'),
    ).toMatchObject({ code: 'READ_ONLY_VIOLATION', engineCode: sqliteCode });
  });

  it('maps a syntax error to QUERY_ERROR with the position of the "near" snippet', () => {
    const error = queryError(
      { sqliteCode: 'SQLITE_ERROR', message: 'near "FORM": syntax error' },
      'SELECT *\n  FORM t',
    );
    expect(error).toMatchObject({
      code: 'QUERY_ERROR',
      engineCode: 'SQLITE_ERROR',
      position: { offset: 11, line: 2, column: 3 },
    });
  });

  it('maps other engine errors to QUERY_ERROR with the native code and no position', () => {
    const error = queryError(
      { sqliteCode: 'SQLITE_ERROR', message: 'no such table: nope' },
      'SELECT * FROM nope',
    );
    expect(error).toMatchObject({ code: 'QUERY_ERROR', engineCode: 'SQLITE_ERROR' });
    expect(error.position).toBeUndefined();
  });

  it('maps errors that are not SQLite errors to QUERY_ERROR without an engine code', () => {
    const error = queryError(
      { sqliteCode: null, message: 'The supplied SQL string contains no statements' },
      '',
    );
    expect(error).toMatchObject({ code: 'QUERY_ERROR' });
    expect(error.engineCode).toBeUndefined();
  });
});

describe('positionOf', () => {
  it('finds the snippet of "near" and "unrecognized token" messages', () => {
    expect(positionOf('near "SELEC": syntax error', 'SELEC 1')).toEqual({ offset: 0, line: 1, column: 1 });
    expect(positionOf('unrecognized token: "#"', 'SELECT #')).toEqual({ offset: 7, line: 1, column: 8 });
  });

  it('finds the snippet case-insensitively, and puts incomplete input at the end', () => {
    expect(positionOf('near "from": syntax error', 'select 1 FROM')).toEqual({
      offset: 9,
      line: 1,
      column: 10,
    });
    expect(positionOf('incomplete input', 'SELECT (1')).toEqual({ offset: 9, line: 1, column: 10 });
  });

  it('returns undefined when the snippet is not in the statement or there is none', () => {
    expect(positionOf('near "zzz": syntax error', 'SELECT 1')).toBeUndefined();
    expect(positionOf('no such table: t', 'SELECT * FROM t')).toBeUndefined();
  });
});

describe('libSQL files', () => {
  const failure = (message: string) =>
    queryError({ sqliteCode: 'SQLITE_ERROR', message, missing: false }, 'SELECT 1');

  it('explains the vector index and functions SQLite lacks, and points to a libSQL connection', () => {
    for (const message of [
      'unknown function: libsql_vector_idx()',
      'no such function: vector_extract',
      'no such function: vector32',
    ]) {
      const error = failure(message);
      expect(error, message).toMatchObject({ code: 'QUERY_ERROR', message });
      expect(error.hint, message).toMatch(/turso dev --db-file/);
    }
  });

  it('leaves other unknown functions alone', () => {
    expect(failure('no such function: nope').hint).toBeUndefined();
  });
});
