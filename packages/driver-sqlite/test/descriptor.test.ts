import { DriverInfoSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { sqliteDescriptor } from '../src';

const field = (key: string) => sqliteDescriptor.info.fields.find((f) => f.key === key);

describe('sqlite descriptor', () => {
  it('has complete, valid info', () => {
    const { info } = sqliteDescriptor;
    expect(DriverInfoSchema.parse(info)).toEqual(info);
    expect(info).toMatchObject({
      engine: 'sqlite',
      defaultPort: null,
      urlSchemes: ['sqlite'],
      fileExtensions: ['sqlite', 'sqlite3', 'db', 'db3'],
    });
    const keys = info.fields.map((f) => f.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('declares the file and option fields with their defaults (WP 1.3 item 1)', () => {
    expect(field('file')).toMatchObject({ kind: 'file', required: true, fileMode: 'openOrCreate' });
    expect(field('options.create')).toMatchObject({ kind: 'boolean', defaultValue: false });
    expect(field('options.foreignKeys')).toMatchObject({ kind: 'boolean', defaultValue: true });
    expect(field('options.busyTimeoutMs')).toMatchObject({ kind: 'number', defaultValue: 5000 });
    expect(sqliteDescriptor.info.fields.map((f) => f.key)).not.toContain('password');
  });

  it('declares the capabilities WP 1.3 item 1 lists', () => {
    expect(sqliteDescriptor.info.capabilities).toMatchObject({
      schemas: false,
      multipleDatabases: false,
      databaseSwitchInSession: false,
      transactionalDdl: true,
      returning: 'full',
      cancel: true,
      explain: true,
      backup: { kind: 'builtin' },
    });
  });

  it('parses URLs through parseUrl', () => {
    expect(sqliteDescriptor.parseUrl('sqlite:///tmp/a.db').draft).toMatchObject({ file: '/tmp/a.db' });
  });

  it('adjusts RETURNING support to the SQLite version', () => {
    const at = (versionNumber: number | null) =>
      sqliteDescriptor.capabilitiesFor({ version: 'x', versionNumber, flavor: null }).returning;
    expect(at(3_045_001)).toBe('full');
    expect(at(3_035_000)).toBe('full');
    expect(at(3_034_001)).toBe('none');
    expect(at(null)).toBe('full');
  });
});
