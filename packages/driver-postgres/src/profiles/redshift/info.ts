import type { DriverCapabilities, DriverInfo } from '@suite/contracts';

import { postgresInfo } from '../postgres';

// Amazon Redshift's connection form and capabilities (WP 5.6 plan §2.3). A preview: not checked against a live
// cluster until PR 7. Postgres's fields on port 5439; no RETURNING, savepoints, indexes, triggers, sequences or user
// types; schema changes outside a transaction; of the admin features only plans, without ANALYZE (Q11).

const capabilities: DriverCapabilities = {
  schemas: true,
  multipleDatabases: true,
  databaseSwitchInSession: false,
  transactionalDdl: false,
  returning: 'none',
  cancel: true,
  explain: true,
  columnReorder: false,
  objectKinds: ['database', 'schema', 'table', 'view', 'materializedView', 'function', 'procedure'],
  backup: null,
  // Redshift's names take up to 127 bytes.
  identifierMaxLength: 127,
  features: ['explainPlan'],
  savepoints: false,
};

export const redshiftInfo: DriverInfo = {
  engine: 'redshift',
  displayName: 'Amazon Redshift',
  icon: 'redshift',
  defaultPort: 5439,
  fields: postgresInfo.fields.map((field) => {
    if (field.key === 'port') return { ...field, defaultValue: 5439 };
    if (field.key === 'database') return { ...field, placeholder: 'dev' };
    return field;
  }),
  capabilities,
  urlSchemes: ['redshift'],
  fileExtensions: [],
};

/** The same for every cluster: Redshift's capabilities don't follow its build number. */
export const redshiftCapabilitiesFor = (): DriverCapabilities => structuredClone(capabilities);
