import type { ObjectRef } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import type { CatalogSession } from '../src/introspect/catalog';
import { readDdl } from '../src/introspect/ddl';

// ROB-107: SHOW CREATE writes identifiers in double quotes on a session with ANSI_QUOTES, and the SQL export replays
// its DDL on a session without it, so the DDL is read with ANSI_QUOTES (and the combination modes that include it)
// taken out of the session's sql_mode, which is then put back as it was.

const REF: ObjectRef = { connectionId: '', database: 'db', schema: null, name: 't', kind: 'table' };
const CREATE = 'CREATE TABLE `t` (\n  `id` int NOT NULL\n)';

/** A catalog session whose connection answers from `mode`, recording each statement; `failShow` fails SHOW CREATE. */
function fakeSession(mode: string, failShow = false) {
  const sent: string[] = [];
  const connection = {
    query({ sql }: { sql: string }, callback: (error: Error | null, rows: unknown) => void) {
      sent.push(sql);
      if (sql === 'SELECT @@SESSION.sql_mode') callback(null, [[Buffer.from(mode)]]);
      else if (sql.startsWith('SHOW CREATE'))
        callback(failShow ? new Error('boom') : null, [[Buffer.from('t'), Buffer.from(CREATE)]]);
      else callback(null, { affectedRows: 0 });
    },
  };
  const session = {
    connection,
    server: { version: '8.4.0', versionNumber: 80400, flavor: 'mysql', sqlMode: mode },
  } as unknown as CatalogSession;
  return { sent, session };
}

/** The sql_mode values a statement list sets, decoded from their `_utf8mb4 X'…'` literals. */
const modesSet = (sent: string[]): string[] =>
  sent
    .map((sql) => /^SET SESSION sql_mode = _utf8mb4 X'([0-9a-f]*)'$/.exec(sql)?.[1])
    .filter((hex): hex is string => hex !== undefined)
    .map((hex) => Buffer.from(hex, 'hex').toString('utf8'));

describe('readDdl and sql_mode', () => {
  it('reads on the session as it is when its sql_mode quotes with backticks', async () => {
    const { sent, session } = fakeSession('STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES');
    expect(await readDdl(session, 'db', REF)).toBe(CREATE);
    expect(sent).toEqual(['SELECT @@SESSION.sql_mode', 'SHOW CREATE TABLE `db`.`t`']);
  });

  it.each([
    ['ANSI_QUOTES,NO_BACKSLASH_ESCAPES', 'NO_BACKSLASH_ESCAPES'],
    [
      'REAL_AS_FLOAT,PIPES_AS_CONCAT,ANSI_QUOTES,IGNORE_SPACE,ONLY_FULL_GROUP_BY,ANSI',
      'REAL_AS_FLOAT,PIPES_AS_CONCAT,IGNORE_SPACE,ONLY_FULL_GROUP_BY',
    ],
    [
      'PIPES_AS_CONCAT,ANSI_QUOTES,IGNORE_SPACE,ORACLE,NO_KEY_OPTIONS,NO_TABLE_OPTIONS,NO_FIELD_OPTIONS',
      'PIPES_AS_CONCAT,IGNORE_SPACE,NO_KEY_OPTIONS,NO_TABLE_OPTIONS,NO_FIELD_OPTIONS',
    ],
    ['ANSI_QUOTES', ''],
  ])('reads without the double-quote modes of %s, then puts the mode back', async (mode, without) => {
    const { sent, session } = fakeSession(mode);
    expect(await readDdl(session, 'db', REF)).toBe(CREATE);
    expect(sent[2]).toBe('SHOW CREATE TABLE `db`.`t`');
    expect(sent).toHaveLength(4);
    expect(modesSet(sent)).toEqual([without, mode]);
  });

  it('puts the mode back when SHOW CREATE fails', async () => {
    const { sent, session } = fakeSession('ANSI', true);
    await expect(readDdl(session, 'db', REF)).rejects.toThrow();
    expect(modesSet(sent)).toEqual(['', 'ANSI']);
  });
});
