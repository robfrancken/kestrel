import { mariadbDescriptor, mysqlDescriptor } from '@suite/driver-mysql';
import { postgresDescriptor } from '@suite/driver-postgres';
import { sqliteDescriptor } from '@suite/driver-sqlite';
import { describe, expect, it } from 'vitest';

// Query-lens design §4.4: Explain from a captured query is plan-only because no dialect's explain() adds ANALYZE,
// which would run the statement. The dialects are built through their drivers' descriptors, as the connection runtime
// builds them.

const DIALECTS = [
  ['postgres', postgresDescriptor.createDialect({ version: '18.0', versionNumber: 180000, flavor: null })],
  ['mysql', mysqlDescriptor.createDialect({ version: '8.4.0', versionNumber: 80400, flavor: null })],
  [
    'mariadb',
    mariadbDescriptor.createDialect({ version: '11.8.2-MariaDB', versionNumber: 110802, flavor: 'mariadb' }),
  ],
  ['sqlite', sqliteDescriptor.createDialect(null)],
] as const;

describe.each(DIALECTS)("%s's explain()", (_name, dialect) => {
  it('stays plan-only', () => {
    for (const sql of ['select 1', 'delete from users where id = 1', 'update users set a = 1'])
      expect(dialect.explain(sql)).not.toMatch(/analy[sz]e/i);
  });
});
