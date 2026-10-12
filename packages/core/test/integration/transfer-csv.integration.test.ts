import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { CsvImportOptions, ObjectRef, TableDefinition } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import type { CoreServices, OriginPort } from '../../src/services';
import { startImportCsv } from '../../src/transfer/csv/import';
import { startExport } from '../../src/transfer/export/export';
import { windowB } from '../runtime/fakes';
import { setupTransfer } from '../transfer/setup';
import { server } from './live';
import { liveTransfer } from './transfer-live';

// CSV → new table → CSV round trip (WP 2.5 acceptance criterion 2): Unicode, quotes, embedded newlines, NULLs and
// empty strings survive on Postgres, MySQL and SQLite.

const FIXTURE = 'id,name,note\n1,Zoë ✓ 日本,"He said ""hi"", twice"\n2,"multi\nline",\n3,"",plain\n';

const OPTIONS: CsvImportOptions = {
  encoding: 'auto',
  delimiter: 'auto',
  quote: '"',
  header: 'auto',
  nullText: '',
  emptyAsNull: false,
  trim: false,
  useTransaction: true,
  onError: 'abort',
  batchRows: 500,
};

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function table(
  ref: Pick<ObjectRef, 'database' | 'schema'>,
  intType: string,
  textType: string,
): TableDefinition {
  const column = (name: string, dataType: string, nullable: boolean) => ({
    name,
    dataType,
    nullable,
    default: { kind: 'none' as const },
    autoIncrement: false,
    comment: null,
    collation: null,
  });
  return {
    database: ref.database,
    schema: ref.schema,
    name: 'roundtrip',
    columns: [column('id', intType, false), column('name', textType, true), column('note', textType, true)],
    primaryKey: ['id'],
    indexes: [],
    foreignKeys: [],
    checks: [],
    uniques: [],
    comment: null,
    options: {},
  };
}

async function roundTrip(
  services: CoreServices,
  origin: OriginPort,
  dir: string,
  definition: TableDefinition,
  connectionId: string,
  finished: (jobId: string) => Promise<{ status: string; error: unknown }>,
): Promise<string> {
  const input = path.join(dir, 'in.csv');
  writeFileSync(input, FIXTURE);
  const started = await startImportCsv(
    services,
    {
      filePath: input,
      target: { kind: 'new', table: definition },
      mapping: [
        { source: 0, target: 'id' },
        { source: 1, target: 'name' },
        { source: 2, target: 'note' },
      ],
      options: OPTIONS,
    },
    origin,
  );
  if (!('jobId' in started)) throw new Error('expected a job');
  expect(await finished(started.jobId)).toMatchObject({ status: 'ok', error: null });
  const output = path.join(dir, 'out.csv');
  const ref: ObjectRef = {
    connectionId,
    database: definition.database,
    schema: definition.schema,
    name: 'roundtrip',
    kind: 'table',
  };
  const exported = await startExport(
    services,
    {
      source: { kind: 'table', ref, filters: null, sort: [{ column: 'id', direction: 'asc' }] },
      format: 'csv',
      options: {},
      filePath: output,
    },
    origin,
  );
  expect(await finished(exported.jobId)).toMatchObject({ status: 'ok' });
  return readFileSync(output, 'utf8');
}

describe.each([server('pg14'), server('mysql80'), server('mariadb118')])(
  'CSV round trip on $label',
  (target) => {
    it('imports into a new table and exports the same file', async () => {
      const t = await liveTransfer(target);
      cleanups.push(t.cleanup);
      // A window with only the test database open: a new table's target names no connection.
      await t.services.connections.open('db', windowB);
      const ref = t.ref('roundtrip');
      const definition =
        target.engine === 'postgres' ? table(ref, 'integer', 'text') : table(ref, 'int', 'text');
      expect(await roundTrip(t.services, windowB, t.dir, definition, 'db', (id) => t.finished(id))).toBe(
        FIXTURE,
      );
    });
  },
);

describe('CSV round trip on SQLite', () => {
  it('imports into a new table and exports the same file', async () => {
    const t = setupTransfer();
    await t.core.services.connections.open('conn-1', t.origin);
    const definition = table({ database: null, schema: null }, 'INTEGER', 'TEXT');
    expect(
      await roundTrip(t.core.services, t.origin, t.dir, definition, 'conn-1', (id) => t.finished(id)),
    ).toBe(FIXTURE);
  });
});
