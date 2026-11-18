import { DriverInfoSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { duckdbDescriptor, duckdbInfo } from '../src';
import { params } from './support';

describe('duckdbInfo', () => {
  it('is a valid DriverInfo', () => {
    expect(DriverInfoSchema.parse(duckdbInfo)).toEqual(duckdbInfo);
  });

  it('asks for a file, and whether to create it', () => {
    expect(duckdbInfo.fields.map((f) => f.key)).toEqual(['file', 'options.create']);
    expect(duckdbInfo.fields[0]).toMatchObject({ kind: 'file', required: true, fileMode: 'openOrCreate' });
    expect(duckdbInfo.fields[1]).toMatchObject({ kind: 'boolean', group: 'advanced', defaultValue: false });
  });

  it("opens DuckDB databases and data files, never SQLite's .db", () => {
    expect(duckdbInfo.urlSchemes).toEqual(['duckdb']);
    expect(duckdbInfo.fileExtensions).toEqual([
      'duckdb',
      'ddb',
      'parquet',
      'csv',
      'tsv',
      'json',
      'jsonl',
      'ndjson',
    ]);
  });

  it('declares one database with schemas, transactional DDL, RETURNING and plans', () => {
    expect(duckdbInfo.capabilities).toEqual({
      schemas: true,
      multipleDatabases: false,
      databaseSwitchInSession: false,
      transactionalDdl: true,
      returning: 'full',
      savepoints: false,
      cancel: true,
      explain: true,
      columnReorder: false,
      objectKinds: ['schema', 'table', 'view', 'index', 'sequence', 'type'],
      backup: null,
      identifierMaxLength: 1024,
      features: ['explainPlan', 'explainAnalyze'],
    });
  });
});

describe('duckdbDescriptor', () => {
  it('ties the info, the URL parser, the dialect, sessions, cancel and plans together', async () => {
    expect(duckdbDescriptor.info).toBe(duckdbInfo);
    expect(duckdbDescriptor.parseUrl('duckdb:///tmp/shop.duckdb').draft).toMatchObject({ engine: 'duckdb' });
    expect(duckdbDescriptor.createDialect(null)).toMatchObject({
      engine: 'duckdb',
      parameterStyle: 'dollarNumber',
    });
    expect(typeof duckdbDescriptor.explainPlan).toBe('function');
    const session = await duckdbDescriptor.connect(params(), new AbortController().signal);
    try {
      expect(duckdbDescriptor.capabilitiesFor(session.server)).toEqual(duckdbInfo.capabilities);
      await expect(
        duckdbDescriptor.cancel(session, () => Promise.reject(new Error('unused'))),
      ).resolves.toBeUndefined();
    } finally {
      await session.close();
    }
  });
});
