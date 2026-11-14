import { GRANTS_MAX, type ObjectRef, type PrincipalRef, type PrivilegeGrant } from '@suite/contracts';

import { relationKind, SYSTEM_SCHEMAS, type Catalog } from '../introspect/catalog';

// DriverDescriptor.privileges on Postgres (WP 5.11 plan §2.2 and §2.3): one statement over the ACLs of every database
// (pg_database is shared) and of the session's database's schemas and relations. An object without an ACL has the
// default one (`acldefault`), which is how information_schema.table_privileges lists an owner's privileges. Grantee 0
// is PUBLIC, listed as `{ name: 'public' }`: no role can be called that. Every name the scope filters by is bound as
// a parameter. System schemas are left out unless the scope names one. The core caps the list at GRANTS_MAX; one row
// more tells it the list was cut.

/** One row of the privileges statement, as `asJson` returns it. */
export interface PgAclRow {
  level: 'database' | 'schema' | 'object';
  /** The session's database: where a schema or a relation is. */
  database: string;
  schema: string | null;
  name: string;
  relkind: string | null;
  is_partition: boolean;
  grantee: string;
  grantor: string | null;
  privilege: string;
  grantable: boolean;
}

const SYSTEM = SYSTEM_SCHEMAS.map((name) => `'${name}'`).join(', ');

const ACLS = `SELECT 'database' AS level, NULL::text AS schema, d.datname::text AS name, NULL::text AS relkind,
    false AS is_partition, false AS in_system, a.grantor, a.grantee, a.privilege_type, a.is_grantable
  FROM pg_database d CROSS JOIN LATERAL aclexplode(coalesce(d.datacl, acldefault('d', d.datdba))) a
  WHERE NOT d.datistemplate
  UNION ALL
  SELECT 'schema', NULL, n.nspname::text, NULL, false, n.nspname IN (${SYSTEM}),
    a.grantor, a.grantee, a.privilege_type, a.is_grantable
  FROM pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
  WHERE n.nspname !~ '^pg_(toast|temp)'
  UNION ALL
  SELECT 'object', n.nspname::text, c.relname::text, c.relkind::text, c.relispartition, n.nspname IN (${SYSTEM}),
    a.grantor, a.grantee, a.privilege_type, a.is_grantable
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(coalesce(c.relacl, acldefault(CASE WHEN c.relkind = 'S' THEN 's' ELSE 'r' END, c.relowner))) a
  WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f', 'S') AND n.nspname !~ '^pg_(toast|temp)'`;

/** The statement for `scope`, and the parameters it binds. */
export function privilegesSql(scope: { principal?: PrincipalRef; object?: ObjectRef }): {
  sql: string;
  params: string[];
} {
  const params: string[] = [];
  const bind = (value: string): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const where: string[] = [];
  if (scope.principal) where.push(`g.grantee = ${bind(scope.principal.name)}`);
  const { object } = scope;
  if (object?.kind === 'database') {
    const name = bind(object.name);
    where.push(
      `((g.level = 'database' AND g.name = ${name}) OR (g.level <> 'database' AND current_database() = ${name}))`,
    );
  } else if (object?.kind === 'schema') {
    const name = bind(object.name);
    where.push(`((g.level = 'schema' AND g.name = ${name}) OR (g.level = 'object' AND g.schema = ${name}))`);
  } else if (object) {
    where.push(
      `g.level = 'object' AND g.schema IS NOT DISTINCT FROM ${object.schema === null ? 'NULL' : bind(object.schema)}` +
        ` AND g.name = ${bind(object.name)}`,
    );
  }
  // A scope that names a schema (or an object in one) shows it even when it's a system schema.
  if (object === undefined || object.kind === 'database') where.push('NOT g.in_system');
  const sql = `SELECT g.level, current_database() AS database, g.schema, g.name, g.relkind, g.is_partition, g.grantee,
  g.grantor, g.privilege_type AS privilege, g.is_grantable AS grantable
FROM (SELECT x.level, x.schema, x.name, x.relkind, x.is_partition, x.in_system, x.privilege_type, x.is_grantable,
    CASE WHEN x.grantee = 0 THEN 'public' ELSE pg_get_userbyid(x.grantee)::text END AS grantee,
    pg_get_userbyid(x.grantor)::text AS grantor
  FROM (${ACLS}) x) g${where.length === 0 ? '' : `\nWHERE ${where.join(' AND ')}`}
ORDER BY g.level, g.schema, g.name, g.grantee, g.privilege_type
LIMIT ${GRANTS_MAX + 1}`;
  return { sql, params };
}

export function toPrivilegeGrant(row: PgAclRow): PrivilegeGrant {
  const base = {
    principal: { name: row.grantee },
    privilege: row.privilege,
    grantable: row.grantable,
    grantor: row.grantor,
  };
  if (row.level === 'database')
    return { ...base, object: { kind: 'database', name: row.name, pattern: null } };
  if (row.level === 'schema')
    return { ...base, object: { kind: 'schema', name: row.name, pattern: null, database: row.database } };
  const kind = relationKind(row.relkind ?? 'r', row.is_partition) ?? 'table';
  return {
    ...base,
    object: {
      kind: 'object',
      ref: { connectionId: '', database: row.database, schema: row.schema, name: row.name, kind },
    },
  };
}

export async function listPrivileges(
  catalog: Catalog,
  scope: { principal?: PrincipalRef; object?: ObjectRef },
): Promise<PrivilegeGrant[]> {
  const { sql, params } = privilegesSql(scope);
  return (await catalog.rows<PgAclRow>(sql, params)).map(toPrivilegeGrant);
}
