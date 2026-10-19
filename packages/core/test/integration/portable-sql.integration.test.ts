import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { EventPayload, ObjectRef, ResultInfo } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import results from '#core/handlers/results';
import { startExport } from '#core/transfer/export/export';
import { waitForRun } from '../query/setup';
import { windowA } from '../runtime/fakes';
import { createItems, server, superuserPassword, type Server } from './live';
import { liveTransfer } from './transfer-live';

// ROB-100: SQL text the core writes for another session or client (Copy as SQL INSERT, the SQL export) reads the
// same under every sql_mode. It is written on a connection whose Startup SQL turns NO_BACKSLASH_ESCAPES on or off,
// then replayed on sessions with and without NO_BACKSLASH_ESCAPES and ANSI_QUOTES. Each line runs as one call, and
// the driver never sends several statements in one, so a value that broke out into a second statement would fail its
// call; every value must then read back exactly.
//
// ROB-107: results that aren't editable (a join, every result of a read-only connection) are copied for their
// connection too. An exported table's DDL, whose SHOW CREATE text writes a quote in a string as \' in every sql_mode,
// reads back exactly when the server's own client replays the file on a session with NO_BACKSLASH_ESCAPES: the
// export's set-up turns it off first.

const VALUES = [
  'C:\\temp\\x',
  "it's",
  'nul\u0000byte',
  'two\nlines',
  "x\\'); DROP TABLE items; -- ",
  'emoji 😀',
  'plain',
];

const STARTUP = {
  on: "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES'",
  off: "SET SESSION sql_mode = 'STRICT_ALL_TABLES'",
};

const REPLAY_MODES = [
  'STRICT_ALL_TABLES',
  'STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES',
  'STRICT_ALL_TABLES,ANSI_QUOTES',
  'STRICT_ALL_TABLES,ANSI_QUOTES,NO_BACKSLASH_ESCAPES',
];

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type Transfer = Awaited<ReturnType<typeof liveTransfer>>;

const quiet = () => ({
  origin: 'editor' as const,
  signal: new AbortController().signal,
  batchSize: 100,
  onColumns: () => undefined,
  onRows: () => Promise.resolve(),
});

/** Closes connection `db`, saves its startup SQL and opens it again. */
async function reopen(t: Transfer, startupSql: string): Promise<void> {
  await t.runtime.connections.close('db', windowA);
  const config = t.store.connections.get('db');
  if (!config) throw new Error('no connection db');
  t.store.connections.save({ ...config, startupSql });
  await t.runtime.connections.open('db', windowA);
}

/** Copy as SQL INSERT of every row of `resultId`, as results.copy writes it. */
async function copyResult(t: Transfer, resultId: string): Promise<string> {
  const copy = results['results.copy'];
  if (!copy) throw new Error('no results.copy handler');
  const { text } = await copy(
    {
      resultId,
      ranges: [{ rowStart: 0, rowEnd: VALUES.length, colStart: 0, colEnd: 2 }],
      format: 'sqlInsert',
      includeHeaders: false,
      tableName: 'items',
    },
    { services: t.services, signal: new AbortController().signal, origin: windowA },
  );
  return text;
}

/** Copy as SQL INSERT of every row of a table page. */
async function copyAsInsert(t: Transfer, ref: ObjectRef): Promise<string> {
  const page = await t.internals.table.page(
    { ref, filters: null, sort: [{ column: 'id', direction: 'asc' }], offset: 0, limit: 100 },
    windowA,
  );
  return copyResult(t, page.result.resultId);
}

/** Runs `sql` on a query tab and returns the result query.resultOpened reported. */
async function queryResult(t: Transfer, sql: string): Promise<ResultInfo> {
  const started = await t.internals.queries.run(
    { connectionId: 'db', sessionKey: 'tab:q', sql, sqlOffset: 0 },
    windowA,
  );
  if (started.status !== 'started') throw new Error('expected the run to start');
  const run = await waitForRun(t.events, started.runId, 15_000);
  const opened = run.events.find((e) => e.event === 'query.resultOpened');
  if (!opened) throw new Error(`${sql} opened no result`);
  return (opened.payload as EventPayload<'query.resultOpened'>).result;
}

/** Saves connection `db` with `safeMode`. */
function setSafeMode(t: Transfer, safeMode: 'off' | 'readOnly'): void {
  const config = t.store.connections.get('db');
  if (!config) throw new Error('no connection db');
  t.store.connections.save({ ...config, safeMode });
}

/** Copy as SQL INSERT of a join of `items` with itself, a result that isn't editable. */
async function copyJoin(t: Transfer): Promise<string> {
  const result = await queryResult(
    t,
    'SELECT a.id, a.label FROM items a JOIN items b ON b.id = a.id ORDER BY a.id',
  );
  expect(result).toMatchObject({ editable: null, notEditableReason: 'multipleTables' });
  return copyResult(t, result.resultId);
}

/** Copy as SQL INSERT of a select on a read-only connection, whose results are never editable. */
async function copyReadOnly(t: Transfer): Promise<string> {
  setSafeMode(t, 'readOnly');
  try {
    const result = await queryResult(t, 'SELECT id, label FROM items ORDER BY id');
    expect(result).toMatchObject({ editable: null, notEditableReason: 'readOnly' });
    return await copyResult(t, result.resultId);
  } finally {
    setSafeMode(t, 'off');
  }
}

/** The table exported as SQL, one INSERT per row. */
async function exportAsSql(t: Transfer, ref: ObjectRef): Promise<string> {
  const filePath = path.join(t.dir, 'items.sql');
  const { jobId } = await startExport(
    t.services,
    {
      source: { kind: 'table', ref, filters: null, sort: [{ column: 'id', direction: 'asc' }] },
      format: 'sql',
      options: { sqlRowsPerInsert: 1 },
      filePath,
    },
    windowA,
  );
  expect(await t.finished(jobId)).toMatchObject({ status: 'ok' });
  return readFileSync(filePath, 'utf8');
}

/**
 * Empties `items`, then runs each line of `text` as one statement on a session in `mode`; returns the INSERTs run.
 * An export's set-up and its end run too, after which the session must be back in `mode`.
 */
async function replay(t: Transfer, text: string, mode: string): Promise<number> {
  await t.sql('DELETE FROM items');
  const session = await t.internals.connections.session('db', 'tab:replay');
  const modeNow = async (): Promise<unknown> => {
    let value: unknown = null;
    await session.execute('SELECT @@SESSION.sql_mode', {
      ...quiet(),
      onRows: (rows) => {
        value = rows[0]?.[0];
        return Promise.resolve();
      },
    });
    return value;
  };
  await session.execute(`SET SESSION sql_mode = '${mode}'`, quiet());
  const before = await modeNow();
  const statements = text.split('\n').filter((line) => line !== '');
  for (const statement of statements) await session.execute(statement, quiet());
  expect(await modeNow()).toBe(before);
  return statements.filter((line) => line.startsWith('INSERT')).length;
}

describe.each([server('mysql84'), server('mariadb118')])('portable SQL text on $label', (target: Server) => {
  it.each(['on', 'off'] as const)(
    'reads the same under every sql_mode, written with NO_BACKSLASH_ESCAPES %s',
    async (nbe) => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await reopen(t, STARTUP[nbe]);
      const ref = await createItems(t, target.engine);
      for (const [i, value] of VALUES.entries())
        await t.sql(
          `INSERT INTO items (id, label) VALUES (${i + 1}, _utf8mb4 X'${Buffer.from(value).toString('hex')}')`,
        );
      const stored = VALUES.map((value, i) => [i + 1, value]);
      expect(await t.rows('SELECT id, label FROM items ORDER BY id')).toEqual(stored);

      for (const [what, text] of [
        ['copied from a table page', await copyAsInsert(t, ref)],
        ['copied from a join', await copyJoin(t)],
        ['copied from a read-only connection', await copyReadOnly(t)],
        ['exported', await exportAsSql(t, ref)],
      ] as const) {
        expect(text, what).not.toContain('\\');
        for (const mode of REPLAY_MODES) {
          expect(await replay(t, text, mode), `${what} under ${mode}`).toBe(VALUES.length);
          expect(await t.rows('SELECT id, label FROM items ORDER BY id'), `${what} under ${mode}`).toEqual(
            stored,
          );
        }
      }
    },
  );

  // Written on a session with ANSI_QUOTES, whose SHOW CREATE writes names in double quotes unless the read takes it
  // out. Not with NO_BACKSLASH_ESCAPES: MySQL parses a stored generated column again in the session's sql_mode, so it
  // can't open this table on such a session at all. Replayed by the client inside the server's container, so the
  // machine's own client doesn't matter; without --force, a statement that fails fails the replay.
  it.each(['STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES', 'STRICT_ALL_TABLES,ANSI_QUOTES,NO_BACKSLASH_ESCAPES'])(
    "replays an exported table with CREATE through the server's own client under %s, exactly",
    async (mode) => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await reopen(t, "SET SESSION sql_mode = 'STRICT_ALL_TABLES,ANSI_QUOTES'");
      await t.sql(
        `CREATE TABLE quoted (
           id INT PRIMARY KEY,
           label VARCHAR(100) NOT NULL,
           derived VARCHAR(200) AS (concat(label, ' isn''t')),
           CONSTRAINT quoted_check CHECK (label <> 'don''t')
         )`,
      );
      // The export leaves the generated column out of its INSERTs: MySQL refuses a value for it (ROB-112).
      await t.sql("INSERT INTO quoted (id, label) VALUES (1, 'it''s'), (2, 'emoji 😀')");
      const ddl = await t.internals.schema.ddl(t.ref('quoted'));
      expect(ddl).toMatch(/^CREATE TABLE `quoted`/);
      expect(ddl).toContain("\\'");
      const filePath = path.join(t.dir, 'quoted.sql');
      const { jobId } = await startExport(
        t.services,
        {
          source: {
            kind: 'table',
            ref: t.ref('quoted'),
            filters: null,
            sort: [{ column: 'id', direction: 'asc' }],
          },
          format: 'sql',
          options: { sqlIncludeCreate: true, sqlRowsPerInsert: 1 },
          filePath,
        },
        windowA,
      );
      expect(await t.finished(jobId)).toMatchObject({ status: 'ok' });

      const restored = `${t.database}_r`;
      await t.sql(`CREATE DATABASE \`${restored}\``);
      // Before t.cleanup closes the connection.
      cleanups.unshift(() => t.sql(`DROP DATABASE IF EXISTS \`${restored}\``));
      execFileSync(
        'docker',
        [
          'exec',
          '-i',
          '-e',
          'MYSQL_PWD',
          `suite-test-${target.label}-1`,
          target.engine === 'mariadb' ? 'mariadb' : 'mysql',
          '-uroot',
          '--default-character-set=utf8mb4',
          `--init-command=SET SESSION sql_mode = '${mode}'`,
          `--database=${restored}`,
        ],
        { input: readFileSync(filePath), env: { ...process.env, MYSQL_PWD: superuserPassword(target) } },
      );
      expect(
        await t.rows(
          `SELECT table_name FROM information_schema.tables WHERE table_schema = '${restored}' ORDER BY table_name`,
        ),
      ).toEqual([['quoted']]);
      const read = (database: string) =>
        t.rows(`SELECT id, label, derived FROM \`${database}\`.quoted ORDER BY id`);
      expect(await read(restored)).toEqual([
        [1, "it's", "it's isn't"],
        [2, 'emoji 😀', "emoji 😀 isn't"],
      ]);
      expect(await read(restored)).toEqual(await read(t.database));
      // The CHECK came back with its string as it was written.
      await expect(
        t.sql(`INSERT INTO \`${restored}\`.quoted (id, label) VALUES (3, 'don''t')`),
      ).rejects.toMatchObject({ code: 'QUERY_ERROR' });
    },
  );
});
