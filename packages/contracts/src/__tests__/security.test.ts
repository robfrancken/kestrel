import { describe, expect, it } from 'vitest';

import {
  CORE_METHODS,
  DbPrincipalSchema,
  DriverCapabilitiesSchema,
  LIMITED_BY_MAX_LENGTH,
  PASSWORD_MASK,
  PRINCIPAL_CONFIG_MAX,
  PrivilegeGrantSchema,
  SafetyReasonSchema,
  SECURITY_ATTRIBUTES_MAX,
  SECURITY_LEVEL_PRIVILEGES_MAX,
  SECURITY_TEMPLATES_MAX,
  SecurityCapabilitiesSchema,
  type DbPrincipal,
  type DriverCapabilities,
  type SecurityCapabilities,
} from '../index';

// WP 5.11 PR 1 (plan §4): what losing access is called (K1), the account a connection signs in as, limited lists,
// role settings and preview operation indexes (K2), and what a driver can do with accounts and privileges (K3).

const principal: DbPrincipal = {
  name: 'shop_app',
  host: null,
  kind: 'user',
  canLogin: true,
  attributes: { connectionLimit: 20 },
  memberOf: [],
  passwordExpiresAt: null,
  locked: null,
};

/** A Postgres-like descriptor, as a driver would declare it. */
const SECURITY: SecurityCapabilities = {
  hosts: false,
  attributes: [
    { key: 'superuser', label: 'Superuser', kind: 'boolean', principals: ['role', 'user'] },
    {
      key: 'connectionLimit',
      label: 'Connection limit',
      kind: 'integer',
      principals: ['user'],
      min: -1,
      unlimited: -1,
    },
    { key: 'validUntil', label: 'Valid until', kind: 'timestamp', principals: ['user'] },
  ],
  membership: { admin: true, inherit: true, set: true },
  config: true,
  dropOwned: true,
  privileges: [
    { on: 'database', privileges: ['CONNECT', 'CREATE', 'TEMPORARY'] },
    { on: 'schema', privileges: ['USAGE', 'CREATE'] },
    { on: 'schemaObjects', privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'USAGE'] },
    {
      on: 'table',
      privileges: ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'],
    },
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
  ],
};

const CAPABILITIES: DriverCapabilities = {
  schemas: true,
  multipleDatabases: true,
  databaseSwitchInSession: false,
  transactionalDdl: true,
  returning: 'full',
  cancel: true,
  explain: true,
  columnReorder: false,
  objectKinds: ['table'],
  backup: null,
  identifierMaxLength: 63,
  features: ['principals', 'privileges', 'securityDdl'],
};

describe('users and privileges (WP 5.11 PR 1)', () => {
  it('names losing access as a safety reason (K1)', () => {
    expect(SafetyReasonSchema.parse('revokesAccess')).toBe('revokesAccess');
  });

  it('marks the connection’s own account and lists a role’s settings, or neither (K2)', () => {
    expect(DbPrincipalSchema.parse(principal)).toEqual(principal);
    const own = {
      ...principal,
      current: true,
      config: [{ parameter: 'search_path', value: 'app, "$user"' }],
    };
    expect(DbPrincipalSchema.parse(own)).toEqual(own);
    expect(DbPrincipalSchema.safeParse({ ...principal, current: 'yes' }).success).toBe(false);
    expect(
      DbPrincipalSchema.safeParse({ ...principal, config: [{ parameter: 'search_path = x', value: 'y' }] })
        .success,
    ).toBe(false);
    const many = Array.from({ length: PRINCIPAL_CONFIG_MAX + 1 }, (_, i) => ({
      parameter: `p${i}`,
      value: '',
    }));
    expect(DbPrincipalSchema.safeParse({ ...principal, config: many }).success).toBe(false);
  });

  it('lets users.list say which privilege limits it (K2)', () => {
    const list = CORE_METHODS['users.list'].result;
    for (const limitedBy of [undefined, null, 'SELECT on mysql.user'])
      expect(
        list.safeParse({ items: [principal], truncated: false, limitedBy }).success,
        String(limitedBy),
      ).toBe(true);
    expect(
      list.safeParse({ items: [], truncated: false, limitedBy: 'x'.repeat(LIMITED_BY_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
  });

  it('names the operation each previewed statement belongs to (K2)', () => {
    const preview = CORE_METHODS['users.preview'].result;
    const result = (statements: object[]) => ({ statements, warnings: [], transactional: true });
    expect(preview.safeParse(result([{ display: 'DROP ROLE "x"', operation: 0 }])).success).toBe(true);
    expect(preview.safeParse(result([{ display: 'DROP ROLE "x"' }])).success).toBe(false);
    expect(preview.safeParse(result([{ display: 'DROP ROLE "x"', operation: -1 }])).success).toBe(false);
    expect(preview.safeParse(result([{ display: 'DROP ROLE "x"', operation: 0.5 }])).success).toBe(false);
  });

  it('lets a schema-level grant name its database (K2)', () => {
    const grant = (object: object) => ({
      principal: { name: 'app' },
      privilege: 'USAGE',
      grantable: false,
      grantor: null,
      object,
    });
    for (const database of [undefined, null, 'analytics'])
      expect(
        PrivilegeGrantSchema.safeParse(grant({ kind: 'schema', name: 'public', pattern: null, database }))
          .success,
        String(database),
      ).toBe(true);
    expect(
      PrivilegeGrantSchema.safeParse(grant({ kind: 'schema', name: 'public', pattern: null, database: 1 }))
        .success,
    ).toBe(false);
  });

  it('describes what a driver can do with accounts and privileges, bounded (K3)', () => {
    expect(SecurityCapabilitiesSchema.parse(SECURITY)).toEqual(SECURITY);
    expect(DriverCapabilitiesSchema.parse(CAPABILITIES)).toEqual(CAPABILITIES);
    const withSecurity = { ...CAPABILITIES, security: SECURITY };
    expect(DriverCapabilitiesSchema.parse(withSecurity)).toEqual(withSecurity);

    const refused: [string, unknown][] = [
      [
        'too many attributes',
        {
          ...SECURITY,
          attributes: Array.from({ length: SECURITY_ATTRIBUTES_MAX + 1 }, (_, i) => ({
            key: `a${i}`,
            label: 'A',
            kind: 'boolean',
            principals: ['role'],
          })),
        },
      ],
      [
        'an attribute key that is not a name',
        { ...SECURITY, attributes: [{ ...SECURITY.attributes[0], key: 'a b' }] },
      ],
      ['a lower-case privilege', { ...SECURITY, privileges: [{ on: 'table', privileges: ['select'] }] }],
      [
        'too many privileges on a level',
        {
          ...SECURITY,
          privileges: [
            {
              on: 'table',
              privileges: Array.from({ length: SECURITY_LEVEL_PRIVILEGES_MAX + 1 }, () => 'SELECT'),
            },
          ],
        },
      ],
      [
        'a template granting on one table',
        {
          ...SECURITY,
          templates: [{ ...SECURITY.templates[0], grants: [{ on: 'table', privileges: ['SELECT'] }] }],
        },
      ],
      [
        'too many templates',
        {
          ...SECURITY,
          templates: Array.from({ length: SECURITY_TEMPLATES_MAX + 1 }, () => SECURITY.templates[0]),
        },
      ],
      [
        'an unknown attribute kind',
        { ...SECURITY, attributes: [{ ...SECURITY.attributes[0], kind: 'json' }] },
      ],
    ];
    for (const [what, security] of refused)
      expect(SecurityCapabilitiesSchema.safeParse(security).success, what).toBe(false);
  });

  it('masks a password in display text with something that is not SQL (Q12 (b))', () => {
    expect(PASSWORD_MASK).toBe('<password>');
  });
});
