import type { DriverCapabilities, DriverInfo } from '@suite/contracts';

import { postgresInfo } from '../postgres';

// CockroachDB's connection form and capabilities (WP 5.6 plan §2.2): Postgres's fields on port 26257, schema changes
// outside a transaction (autocommit_before_ddl), no partitions or foreign tables, no backup tools, and of the admin
// features only plans, server activity and settings (Q11).

const capabilities: DriverCapabilities = {
  schemas: true,
  multipleDatabases: true,
  databaseSwitchInSession: false,
  // CockroachDB commits an open transaction before DDL, so structure changes run statement by statement.
  transactionalDdl: false,
  returning: 'full',
  cancel: true,
  explain: true,
  columnReorder: false,
  objectKinds: postgresInfo.capabilities.objectKinds.filter(
    (kind) => kind !== 'partition' && kind !== 'foreignTable',
  ),
  backup: null,
  identifierMaxLength: postgresInfo.capabilities.identifierMaxLength,
  features: ['explainPlan', 'explainAnalyze', 'processList', 'killProcess', 'serverVariables'],
  savepoints: true,
};

export const cockroachdbInfo: DriverInfo = {
  engine: 'cockroachdb',
  displayName: 'CockroachDB',
  icon: 'cockroachdb',
  defaultPort: 26257,
  fields: postgresInfo.fields.map((field) => {
    if (field.key === 'port') return { ...field, defaultValue: 26257 };
    if (field.key === 'database') return { ...field, placeholder: 'defaultdb' };
    return field;
  }),
  capabilities,
  urlSchemes: ['cockroachdb'],
  fileExtensions: [],
};

/** The same on every version the driver supports (CockroachDB 24.3 and later). */
export const cockroachdbCapabilitiesFor = (): DriverCapabilities => structuredClone(capabilities);
