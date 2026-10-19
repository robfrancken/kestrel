import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CsvImportOptions, FilterGroup, ObjectRef, RowChange } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { startImportCsv } from '#core/transfer/csv/import';
import { startExport } from '#core/transfer/export/export';
import { windowA } from '../runtime/fakes';
import { createItems, liveDatabase, server, type Server } from './live';
import { liveTransfer } from './transfer-live';

// ROB-96: the dialect writes literals for the session that runs them, as that session reads them after its startup
// SQL. On MySQL and MariaDB, Startup SQL turning NO_BACKSLASH_ESCAPES on or off changes how a backslash is written;
// a session opened after the startup SQL changed keeps its own mode while meta keeps the old one, so row edits, table
// pages, CSV imports and exports each write for their own session. The shared servers' global sql_mode has
// NO_BACKSLASH_ESCAPES off and mustn't change, so "on at connect, off after startup" is a session opened after its
// startup SQL turned it off. Postgres literals read the same whatever standard_conforming_strings says.

/** C:\temp\'x: a backslash before a letter, and one before a quote. */
const VALUE = "C:\\temp\\'x";

const NBE_ON = "SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_BACKSLASH_ESCAPES'";
const NBE_OFF = "SET SESSION sql_mode = 'STRICT_ALL_TABLES'";
/** VALUE as each MySQL mode writes it: backslashes as they are, or each one escaped. */
const WRITTEN = { on: "'C:\\temp\\''x'", off: "'C:\\\\temp\\\\''x'" };

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

type Live = Awaited<ReturnType<typeof liveDatabase>>;

/** Saves `startupSql` to connection `db`: sessions opened from now on run it. */
function editStartup(live: Live, startupSql: string | null): void {
  const config = live.store.connections.get('db');
  if (!config) throw new Error('no connection db');
  live.store.connections.save({ ...config, startupSql });
}

/** Closes connection `db`, saves its startup SQL and opens it again. */
async function reopen(live: Live, startupSql: string | null): Promise<void> {
  await live.runtime.connections.close('db', windowA);
  editStartup(live, startupSql);
  await live.runtime.connections.open('db', windowA);
}

const labelIs = (value: string): FilterGroup => ({
  type: 'group',
  id: 'g',
  enabled: true,
  op: 'and',
  items: [{ type: 'condition', id: 'c', enabled: true, column: 'label', operator: 'eq', value }],
});

/** The rows of `ref` whose label is VALUE, through table.page on browse. */
async function rowsWithValue(live: Live, ref: ObjectRef): Promise<unknown[][]> {
  const page = await live.internals.table.page(
    { ref, filters: labelIs(VALUE), sort: [], offset: 0, limit: 10 },
    windowA,
  );
  return page.rows;
}

/** Previews, then commits, inserting VALUE as row 1: the previewed statement, and the row read back. */
async function insertValue(live: Live, ref: ObjectRef): Promise<{ statement: string; rows: unknown[][] }> {
  const changes: RowChange[] = [{ op: 'insert', values: { id: 1, label: VALUE } }];
  const { statements } = await live.internals.edits.preview(ref, changes);
  expect(await live.internals.edits.commit(ref, changes)).toMatchObject({ status: 'applied' });
  return { statement: statements[0] ?? '', rows: await rowsWithValue(live, ref) };
}

/** How the connection's dialect (meta's reading) writes VALUE. */
const connectionWrites = (live: Live): string => live.internals.connections.dialect('db').literal(VALUE);

describe.each([server('mysql84'), server('mariadb118')])(
  'the session dialect on $label',
  (target: Server) => {
    it('follows Startup SQL that turns NO_BACKSLASH_ESCAPES on', async () => {
      const live = await liveDatabase(target);
      cleanups.push(live.cleanup);
      await reopen(live, NBE_ON);
      expect(connectionWrites(live)).toBe(WRITTEN.on);
      const ref = await createItems(live, target.engine);
      const { statement, rows } = await insertValue(live, ref);
      expect(statement).toContain(WRITTEN.on);
      expect(rows).toEqual([[1, VALUE]]);
    });

    it.each([
      { meta: 'on', browse: 'off', startup: [NBE_ON, NBE_OFF] },
      { meta: 'off', browse: 'on', startup: [NBE_OFF, NBE_ON] },
    ] as const)(
      'writes for a session opened after Startup SQL changed: meta $meta, browse $browse',
      async ({ meta, browse, startup }) => {
        const live = await liveDatabase(target);
        cleanups.push(live.cleanup);
        await reopen(live, startup[0]);
        // Browse opens after the change, for the table's creation: it reads the other mode than meta.
        editStartup(live, startup[1]);
        const ref = await createItems(live, target.engine);
        expect(connectionWrites(live)).toBe(WRITTEN[meta]);
        const { statement, rows } = await insertValue(live, ref);
        expect(statement).toContain(WRITTEN[browse]);
        expect(rows).toEqual([[1, VALUE]]);
      },
    );
  },
);

describe.each([server('mysql84'), server('mariadb118')])(
  'CSV import and export on $label',
  (target: Server) => {
    const OPTIONS: CsvImportOptions = {
      encoding: 'auto',
      delimiter: ',',
      quote: '"',
      header: true,
      nullText: '',
      emptyAsNull: false,
      trim: false,
      useTransaction: true,
      onError: 'abort',
      batchRows: 500,
    };

    it("write for the job's session, opened after Startup SQL turned NO_BACKSLASH_ESCAPES off", async () => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      await reopen(t, NBE_ON);
      const ref = await createItems(t, target.engine);
      editStartup(t, NBE_OFF);
      expect(connectionWrites(t)).toBe(WRITTEN.on);

      const input = path.join(t.dir, 'in.csv');
      writeFileSync(input, `id,label\n1,${VALUE}\n2,plain\n`);
      const imported = await startImportCsv(
        t.services,
        {
          filePath: input,
          target: { kind: 'existing', ref },
          mapping: [
            { source: 0, target: 'id' },
            { source: 1, target: 'label' },
          ],
          options: OPTIONS,
        },
        windowA,
      );
      if (!('jobId' in imported)) throw new Error('expected a job');
      expect(await t.finished(imported.jobId)).toMatchObject({ status: 'ok', error: null });
      expect(await t.rows('SELECT id, label FROM items ORDER BY id')).toEqual([
        [1, VALUE],
        [2, 'plain'],
      ]);

      const output = path.join(t.dir, 'out.csv');
      const exported = await startExport(
        t.services,
        {
          source: { kind: 'table', ref, filters: labelIs(VALUE), sort: [] },
          format: 'csv',
          options: {},
          filePath: output,
        },
        windowA,
      );
      expect(await t.finished(exported.jobId)).toMatchObject({ status: 'ok' });
      expect(readFileSync(output, 'utf8')).toBe(`id,label\n1,${VALUE}\n`);
    });
  },
);

describe('the session dialect on pg18', () => {
  it.each(['on', 'off'])(
    'writes literals that read the same with standard_conforming_strings %s',
    async (setting) => {
      const live = await liveDatabase(server('pg18'));
      cleanups.push(live.cleanup);
      await reopen(live, `SET standard_conforming_strings = ${setting}`);
      const ref = await createItems(live, 'postgres');
      const { statement, rows } = await insertValue(live, ref);
      expect(statement).toContain("E'C:\\\\temp\\\\''x'");
      expect(rows).toEqual([[1, VALUE]]);
    },
  );
});
