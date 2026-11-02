import { DriverInfoSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { clickhouseInfo } from '../src';

// Plan §2.2 and §2.12: the connection form's fields, the capabilities and the URL schemes.

describe('clickhouseInfo', () => {
  it('is valid driver info, with ClickHouse’s identity and schemes', () => {
    expect(DriverInfoSchema.parse(clickhouseInfo)).toEqual(clickhouseInfo);
    expect(clickhouseInfo).toMatchObject({
      engine: 'clickhouse',
      displayName: 'ClickHouse',
      icon: 'clickhouse',
      defaultPort: 8443,
      urlSchemes: ['clickhouse', 'ch'],
      fileExtensions: [],
    });
  });

  it('has a host, a port, a user, a password, a database and advanced settings', () => {
    expect(clickhouseInfo.fields.map((f) => f.key)).toEqual([
      'host',
      'port',
      'user',
      'password',
      'database',
      'options.settings',
    ]);
    expect(clickhouseInfo.fields.find((f) => f.key === 'host')).toMatchObject({
      required: true,
      placeholder: 'localhost',
    });
    expect(clickhouseInfo.fields.find((f) => f.key === 'password')?.kind).toBe('password');
    expect(clickhouseInfo.fields.find((f) => f.key === 'options.settings')).toMatchObject({
      label: 'Settings',
      group: 'advanced',
    });
  });

  it('says in the port’s help that an SSH tunnel needs the server’s HTTP port, 8123 (Review Focus 5)', () => {
    const help = clickhouseInfo.fields.find((f) => f.key === 'port')?.help ?? '';
    expect(help).toContain('Through an SSH tunnel, enter the server’s HTTP port (8123).');
    expect(help).toContain('8443');
  });

  it('declares no transactions, no row edits and the structure changes ClickHouse takes', () => {
    expect(clickhouseInfo.capabilities).toEqual({
      schemas: false,
      multipleDatabases: true,
      databaseSwitchInSession: true,
      transactionalDdl: false,
      returning: 'none',
      cancel: true,
      explain: true,
      columnReorder: false,
      objectKinds: ['database', 'table', 'view', 'materializedView', 'function'],
      backup: null,
      identifierMaxLength: 255,
      features: [],
      savepoints: false,
      transactions: false,
      rowEdits: false,
      structureChanges: ['addColumn', 'alterColumn', 'dropColumn', 'renameColumn', 'setComment'],
      structureOperations: [
        'createTable',
        'alterTable',
        'dropObject',
        'truncateTable',
        'renameObject',
        'createDatabase',
      ],
      alterColumnParts: ['comment'],
    });
  });
});
