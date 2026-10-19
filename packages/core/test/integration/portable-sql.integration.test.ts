import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { ObjectRef } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import results from '#core/handlers/results';
import { startExport } from '#core/transfer/export/export';
import { windowA } from '../runtime/fakes';
import { createItems, server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// ROB-100: SQL text the core writes for another session or client (Copy as SQL INSERT, the SQL export) reads the
// same under every sql_mode. It is written on a connection whose Startup SQL turns NO_BACKSLASH_ESCAPES on or off,
// then replayed on sessions with and without NO_BACKSLASH_ESCAPES and ANSI_QUOTES. Each line runs as one call, and
// the driver never sends several statements in one, so a value that broke out into a second statement would fail its
// call; every value must then read back exactly.

const VALUES = [
  'C:\\temp\\x',
  "it's",
  'nul\u0000byte',
  'two\nlines',
  "x\\'); DROP TABLE items; -- ",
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

/** Copy as SQL INSERT of every row of a table page, as results.copy writes it. */
async function copyAsInsert(t: Transfer, ref: ObjectRef): Promise<string> {
  const page = await t.internals.table.page(
    { ref, filters: null, sort: [{ column: 'id', direction: 'asc' }], offset: 0, limit: 100 },
    windowA,
  );
  const copy = results['results.copy'];
  if (!copy) throw new Error('no results.copy handler');
  const { text } = await copy(
    {
      resultId: page.result.resultId,
      ranges: [{ rowStart: 0, rowEnd: VALUES.length, colStart: 0, colEnd: 2 }],
      format: 'sqlInsert',
      includeHeaders: false,
      tableName: 'items',
    },
    { services: t.services, signal: new AbortController().signal, origin: windowA },
  );
  return text;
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

/** Empties `items`, then runs each line of `text` as one statement on a session in `mode`; returns the count. */
async function replay(t: Transfer, text: string, mode: string): Promise<number> {
  await t.sql('DELETE FROM items');
  const session = await t.internals.connections.session('db', 'tab:replay');
  await session.execute(`SET SESSION sql_mode = '${mode}'`, quiet());
  const statements = text.split('\n').filter((line) => line !== '');
  for (const statement of statements) await session.execute(statement, quiet());
  return statements.length;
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
        ['copied', await copyAsInsert(t, ref)],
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
});
