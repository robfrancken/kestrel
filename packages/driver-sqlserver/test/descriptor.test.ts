import { DriverInfoSchema } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { sqlserverInfo } from '../src';

describe('sqlserverInfo', () => {
  it('is a valid DriverInfo', () => {
    expect(DriverInfoSchema.parse(sqlserverInfo)).toEqual(sqlserverInfo);
  });

  it('names the engine, its port and its URL schemes', () => {
    expect(sqlserverInfo).toMatchObject({
      engine: 'sqlserver',
      displayName: 'SQL Server',
      icon: 'sqlserver',
      defaultPort: 1433,
      urlSchemes: ['sqlserver', 'mssql'],
      fileExtensions: [],
    });
  });

  it('asks for host, port, user, password and database, and strict encryption among the advanced fields', () => {
    expect(sqlserverInfo.fields.map((field) => [field.key, field.kind, field.group, field.required])).toEqual(
      [
        ['host', 'text', 'main', true],
        ['port', 'number', 'main', false],
        ['user', 'text', 'main', true],
        ['password', 'password', 'main', false],
        ['database', 'text', 'main', false],
        ['options.strictEncryption', 'boolean', 'advanced', false],
      ],
    );
    const field = (key: string) => sqlserverInfo.fields.find((each) => each.key === key);
    expect(field('host')).toMatchObject({ placeholder: 'localhost' });
    expect(field('host')?.help).toMatch(/named instance/);
    expect(field('port')).toMatchObject({ defaultValue: 1433 });
    expect(field('database')).toMatchObject({ placeholder: 'master' });
    expect(field('options.strictEncryption')).toMatchObject({
      label: 'Strict encryption (TDS 8.0)',
      defaultValue: false,
    });
    expect(field('options.strictEncryption')?.help).toMatch(/verify-ca or verify-full/);
  });

  it('declares schemas, databases, transactional DDL, OUTPUT, cancel and plans, and no backups', () => {
    expect(sqlserverInfo.capabilities).toEqual({
      schemas: true,
      multipleDatabases: true,
      databaseSwitchInSession: true,
      transactionalDdl: true,
      returning: 'full',
      cancel: true,
      explain: true,
      columnReorder: false,
      objectKinds: [
        'database',
        'schema',
        'table',
        'view',
        'function',
        'procedure',
        'trigger',
        'sequence',
        'type',
        'index',
      ],
      backup: null,
      identifierMaxLength: 128,
      features: ['explainPlan', 'explainAnalyze'],
    });
  });
});
