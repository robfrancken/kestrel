import type { SqlFileEncoding, SqlFileEol } from '@suite/contracts';

// The `files` scenario's SQL files (database 1.x §6.3): /mock/project/queries/*.sql, each in its own encoding and
// line endings, all runnable against the fixture shop database.

export interface MockSqlFile {
  text: string;
  encoding: SqlFileEncoding;
  eol: SqlFileEol;
  modifiedAt: string;
}

export const MOCK_SQL_FOLDER = '/mock/project/queries';

const SEEDED_AT = '2026-10-01T09:00:00.000Z';

export const MOCK_SQL_FILES: Readonly<Record<string, MockSqlFile>> = {
  [`${MOCK_SQL_FOLDER}/monthly.sql`]: {
    text: '-- Paid orders per month\nSELECT substr(created_at, 1, 7) AS month, count(*) AS orders\nFROM orders\nWHERE status = \'paid\'\nGROUP BY 1\nORDER BY 1;\n',
    encoding: 'utf8',
    eol: 'lf',
    modifiedAt: SEEDED_AT,
  },
  [`${MOCK_SQL_FOLDER}/orders.sql`]: {
    text: 'SELECT * FROM orders\nORDER BY created_at DESC\nLIMIT 50;\n',
    encoding: 'utf8',
    eol: 'crlf',
    modifiedAt: SEEDED_AT,
  },
  [`${MOCK_SQL_FOLDER}/customers.sql`]: {
    text: 'SELECT id, name, email\nFROM customers\nORDER BY name;\n',
    encoding: 'utf8bom',
    eol: 'lf',
    modifiedAt: SEEDED_AT,
  },
};

export const MOCK_SQL_FILE_PATHS: readonly string[] = Object.keys(MOCK_SQL_FILES);
