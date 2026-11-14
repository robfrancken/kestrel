import {
  DbPrincipalSchema,
  PRINCIPAL_CONFIG_MAX,
  PrivilegeGrantSchema,
  SecurityCapabilitiesSchema,
} from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { postgresCapabilitiesFor } from '../src/capabilities';
import { postgresDescriptor, postgresInfo } from '../src/descriptor';
import type { Catalog } from '../src/introspect/catalog';
import { securityCapabilitiesPostgres } from '../src/security/capabilities';
import {
  currentAccount,
  listPrincipals,
  principalsSql,
  toDbPrincipal,
  type PgRoleRow,
} from '../src/security/principals';
import { listPrivileges, toPrivilegeGrant, type PgAclRow } from '../src/security/privileges';

// Roles and privileges on Postgres (WP 5.11 plan §2.2, Task 2.1): pg_roles (never pg_authid), pg_auth_members and
// pg_db_role_setting; ACLs with their defaults from pg_database, pg_namespace and pg_class.

const role = (overrides: Partial<PgRoleRow> = {}): PgRoleRow => ({
  name: 'shop_app',
  can_login: true,
  superuser: false,
  createdb: false,
  createrole: false,
  inherit: true,
  replication: false,
  bypassrls: false,
  connection_limit: 20,
  valid_until: null,
  built_in: false,
  member_of: [],
  config: [],
  ...overrides,
});

const acl = (overrides: Partial<PgAclRow> = {}): PgAclRow => ({
  level: 'object',
  database: 'shop',
  schema: 'public',
  name: 'orders',
  relkind: 'r',
  is_partition: false,
  grantee: 'shop_app',
  grantor: 'postgres',
  privilege: 'SELECT',
  grantable: false,
  ...overrides,
});

/** A catalog that answers each statement with `answer(sql)` and records what it was sent, with its parameters. */
function fakeCatalog(answer: (sql: string) => unknown[] = () => []) {
  const sent: { sql: string; params: unknown[] }[] = [];
  const catalog: Catalog = {
    database: 'shop',
    standardStrings: true,
    rows: <T>(sql: string, params: unknown[] = []) => {
      sent.push({ sql, params });
      return Promise.resolve(answer(sql) as T[]);
    },
  };
  return { catalog, sent };
}

describe('toDbPrincipal', () => {
  it('maps a role’s attributes, and never a password', () => {
    const principal = toDbPrincipal(role({ valid_until: '2027-01-01T00:00:00.000Z' }));
    expect(DbPrincipalSchema.parse(principal)).toEqual(principal);
    expect(principal).toMatchObject({
      name: 'shop_app',
      host: null,
      kind: 'user',
      canLogin: true,
      passwordExpiresAt: '2027-01-01T00:00:00.000Z',
      locked: null,
      attributes: {
        superuser: false,
        createdb: false,
        createrole: false,
        inherit: true,
        replication: false,
        ignoresRowSecurity: false,
        connectionLimit: 20,
        validUntil: '2027-01-01T00:00:00.000Z',
        builtIn: false,
      },
    });
    expect(Object.keys(principal.attributes).filter((key) => /pass|hash|verifier/i.test(key))).toEqual([]);
  });

  it('calls a role that can’t log in a role, and marks the built-in ones', () => {
    expect(toDbPrincipal(role({ name: 'readers', can_login: false }))).toMatchObject({
      kind: 'role',
      canLogin: false,
    });
    expect(toDbPrincipal(role({ name: 'pg_read_all_data', built_in: true })).attributes.builtIn).toBe(true);
  });

  it('keeps membership options, null before Postgres 16', () => {
    const member_of = [
      { role: 'readers', admin: true, inherit: null, set: null },
      { role: 'writers', admin: false, inherit: false, set: true },
    ];
    expect(toDbPrincipal(role({ member_of })).memberOf).toEqual(member_of);
  });

  it('splits each setting at its first =', () => {
    expect(toDbPrincipal(role({ config: ['search_path=app, "$user"', 'work_mem=64MB'] })).config).toEqual([
      { parameter: 'search_path', value: 'app, "$user"' },
      { parameter: 'work_mem', value: '64MB' },
    ]);
    expect(toDbPrincipal(role({ config: [] })).config).toBeUndefined();
  });

  it('keeps only settings the contract can carry, at most PRINCIPAL_CONFIG_MAX (review of #227)', () => {
    const many = Array.from({ length: PRINCIPAL_CONFIG_MAX + 5 }, (_, i) => `p${i}=v`);
    const principal = toDbPrincipal(role({ config: ['ext.x$y=1', 'ext.ü=2', ...many] }));
    expect(principal.config).toHaveLength(PRINCIPAL_CONFIG_MAX);
    expect(principal.config?.[0]).toEqual({ parameter: 'p0', value: 'v' });
    expect(DbPrincipalSchema.safeParse(principal).success).toBe(true);
  });
});

describe('principals SQL', () => {
  it('reads pg_roles, never pg_authid or rolpassword', () => {
    for (const version of [140000, 160000, null]) {
      const sql = principalsSql(version);
      expect(sql).toContain('pg_roles');
      expect(sql).not.toMatch(/pg_authid|rolpassword/);
    }
  });

  it('asks for INHERIT and SET options only from Postgres 16', () => {
    expect(principalsSql(160000)).toMatch(/inherit_option/);
    expect(principalsSql(150000)).not.toMatch(/inherit_option|set_option/);
    expect(principalsSql(null)).not.toMatch(/inherit_option|set_option/);
  });

  it('reads one row past PRINCIPALS_MAX, so the core can say the list was cut (review of #227)', () => {
    expect(principalsSql(180000)).toMatch(/LIMIT 5001\s*$/);
  });

  it('lists in one reported statement', async () => {
    const { catalog, sent } = fakeCatalog(() => [role(), role({ name: 'readers', can_login: false })]);
    const principals = await listPrincipals(catalog, 180000);
    expect(principals.map((principal) => principal.name)).toEqual(['shop_app', 'readers']);
    expect(sent).toHaveLength(1);
  });

  it('names the account the session signs in as', async () => {
    const { catalog, sent } = fakeCatalog(() => [{ name: 'shop_app' }]);
    expect(await currentAccount(catalog)).toEqual({ principal: { name: 'shop_app' }, limitedBy: null });
    expect(sent[0]?.sql).toMatch(/session_user/);
  });
});

describe('toPrivilegeGrant', () => {
  it('maps a grant on an object, with its kind and the session’s database', () => {
    const grant = toPrivilegeGrant(acl());
    expect(PrivilegeGrantSchema.parse(grant)).toEqual(grant);
    expect(grant).toEqual({
      principal: { name: 'shop_app' },
      privilege: 'SELECT',
      grantable: false,
      grantor: 'postgres',
      object: {
        kind: 'object',
        ref: { connectionId: '', database: 'shop', schema: 'public', name: 'orders', kind: 'table' },
      },
    });
    expect(toPrivilegeGrant(acl({ relkind: 'S', name: 'orders_id_seq' })).object).toMatchObject({
      ref: { kind: 'sequence' },
    });
    expect(toPrivilegeGrant(acl({ relkind: 'r', is_partition: true })).object).toMatchObject({
      ref: { kind: 'partition' },
    });
  });

  it('maps schema and database grants, the schema with its database', () => {
    expect(
      toPrivilegeGrant(acl({ level: 'schema', schema: null, name: 'public', relkind: null })).object,
    ).toEqual({
      kind: 'schema',
      name: 'public',
      pattern: null,
      database: 'shop',
    });
    expect(
      toPrivilegeGrant(
        acl({ level: 'database', schema: null, name: 'analytics', relkind: null, privilege: 'CONNECT' }),
      ).object,
    ).toEqual({ kind: 'database', name: 'analytics', pattern: null });
  });

  it('keeps PUBLIC as the principal public', () => {
    expect(toPrivilegeGrant(acl({ grantee: 'public' })).principal).toEqual({ name: 'public' });
  });
});

describe('privileges SQL', () => {
  const send = async (scope: Parameters<typeof listPrivileges>[1]) => {
    const { catalog, sent } = fakeCatalog(() => [acl()]);
    await listPrivileges(catalog, scope);
    expect(sent).toHaveLength(1);
    return sent[0] ?? { sql: '', params: [] };
  };
  const ref = {
    connectionId: '',
    database: 'shop',
    schema: 'public',
    name: 'orders',
    kind: 'table' as const,
  };

  it('lists the defaults of objects without an ACL, from pg_database, pg_namespace and pg_class', async () => {
    const { sql } = await send({});
    for (const fragment of ['acldefault', 'pg_database', 'pg_namespace', 'pg_class', 'aclexplode'])
      expect(sql).toContain(fragment);
  });

  it('binds every name it filters by, never writing one into the statement', async () => {
    const hostile = `x'); DROP ROLE postgres; --`;
    const byPrincipal = await send({ principal: { name: hostile } });
    expect(byPrincipal.sql).not.toContain(hostile);
    expect(byPrincipal.params).toContain(hostile);
    const byObject = await send({ object: { ...ref, name: hostile } });
    expect(byObject.sql).not.toContain(hostile);
    expect(byObject.params).toEqual(expect.arrayContaining([hostile, 'public']));
  });

  it('scopes to a database, a schema or one object', async () => {
    expect(
      (await send({ object: { ...ref, schema: null, name: 'shop', kind: 'database', database: null } }))
        .params,
    ).toContain('shop');
    expect(
      (await send({ object: { ...ref, schema: null, name: 'public', kind: 'schema' } })).params,
    ).toContain('public');
  });

  it('caps what it reads one past the contract’s limit', async () => {
    expect((await send({})).sql).toMatch(/LIMIT 20001\b/);
  });
});

describe('security capabilities', () => {
  it('follow the version: INHERIT and SET from 16, MAINTAIN from 17', () => {
    const at = (version: number | null) =>
      SecurityCapabilitiesSchema.parse(securityCapabilitiesPostgres(version));
    expect(at(140000).membership).toEqual({ admin: true, inherit: false, set: false });
    expect(at(160000).membership).toEqual({ admin: true, inherit: true, set: true });
    const table = (version: number | null) =>
      at(version).privileges.find((level) => level.on === 'table')?.privileges;
    expect(table(160000)).not.toContain('MAINTAIN');
    expect(table(170000)).toContain('MAINTAIN');
    expect(at(null)).toEqual(at(140000));
  });

  it('are declared with the users features, for the connected server', () => {
    expect(postgresInfo.capabilities.features).toEqual(
      expect.arrayContaining(['principals', 'privileges', 'securityDdl']),
    );
    expect(postgresInfo.capabilities.security).toEqual(securityCapabilitiesPostgres(null));
    expect(
      postgresCapabilitiesFor({ version: '18.0', versionNumber: 180000, flavor: null }).security,
    ).toEqual(securityCapabilitiesPostgres(180000));
    expect(Object.keys(postgresDescriptor)).toEqual(
      expect.arrayContaining(['principals', 'currentAccount', 'privileges']),
    );
  });
});
