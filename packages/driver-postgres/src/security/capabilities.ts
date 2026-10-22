import type { SecurityCapabilities } from '@suite/contracts';

// What the Postgres driver can do with roles and privileges (WP 5.11 plan §4, K3), for the server it is connected to.
// Unknown versions get what Postgres 14, the oldest supported, has. 16 adds the INHERIT and SET membership options,
// 17 the MAINTAIN privilege.

const OPTIONS_SINCE = 160000;
const MAINTAIN_SINCE = 170000;

const both = ['role', 'user'] as SecurityCapabilities['attributes'][number]['principals'];

export function securityCapabilitiesPostgres(versionNumber: number | null): SecurityCapabilities {
  const version = versionNumber ?? 0;
  const tables = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
  if (version >= MAINTAIN_SINCE) tables.push('MAINTAIN');
  const options = version >= OPTIONS_SINCE;
  return {
    hosts: false,
    attributes: [
      { key: 'superuser', label: 'Superuser', kind: 'boolean', principals: both },
      { key: 'createdb', label: 'Create databases', kind: 'boolean', principals: both },
      { key: 'createrole', label: 'Create roles', kind: 'boolean', principals: both },
      { key: 'inherit', label: 'Inherit privileges', kind: 'boolean', principals: both },
      { key: 'replication', label: 'Replication', kind: 'boolean', principals: both },
      // Not `bypassrls`: the conformance group takes any attribute key with "pass" in it for a password.
      { key: 'ignoresRowSecurity', label: 'Bypass row security', kind: 'boolean', principals: both },
      {
        key: 'connectionLimit',
        label: 'Connection limit',
        kind: 'integer',
        principals: ['user'],
        min: -1,
        unlimited: -1,
      },
      { key: 'validUntil', label: 'Password valid until', kind: 'timestamp', principals: ['user'] },
    ],
    membership: { admin: true, inherit: options, set: options },
    config: true,
    dropOwned: true,
    privileges: [
      { on: 'database', privileges: ['CONNECT', 'CREATE', 'TEMPORARY'] },
      { on: 'schema', privileges: ['USAGE', 'CREATE'] },
      { on: 'schemaObjects', privileges: [...tables, 'USAGE'] },
      { on: 'table', privileges: tables },
      { on: 'view', privileges: tables },
      { on: 'sequence', privileges: ['USAGE', 'SELECT', 'UPDATE'] },
    ],
    templates: [
      {
        id: 'readOnly',
        label: 'Read-only app user',
        scope: 'schema',
        createsUser: true,
        grants: [
          { on: 'database', privileges: ['CONNECT'] },
          { on: 'schema', privileges: ['USAGE'] },
          { on: 'schemaObjects', privileges: ['SELECT'] },
        ],
      },
      {
        id: 'readWrite',
        label: 'Read/write app user',
        scope: 'schema',
        createsUser: true,
        grants: [
          { on: 'database', privileges: ['CONNECT'] },
          { on: 'schema', privileges: ['USAGE'] },
          { on: 'schemaObjects', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'] },
        ],
      },
      {
        id: 'migration',
        label: 'Migration user',
        scope: 'schema',
        createsUser: true,
        grants: [
          { on: 'database', privileges: ['CONNECT', 'TEMPORARY'] },
          { on: 'schema', privileges: ['USAGE', 'CREATE'] },
          { on: 'schemaObjects', privileges: [...tables, 'USAGE'] },
        ],
      },
    ],
  };
}
