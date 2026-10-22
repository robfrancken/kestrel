import {
  CONFIG_PARAMETER_PATTERN,
  PRINCIPAL_CONFIG_MAX,
  PRINCIPAL_NAME_MAX,
  PRINCIPALS_MAX,
  suiteError,
  type DbPrincipal,
  type PrincipalRef,
} from '@suite/contracts';

import type { Catalog } from '../introspect/catalog';

// DriverDescriptor.principals and currentAccount on Postgres (WP 5.11 plan §2.2): one pg_roles statement, never
// pg_authid, so no password or verifier is ever read (pg_roles shows rolpassword as ******** anyway, and it isn't
// selected). Membership from pg_auth_members, whose INHERIT and SET options exist from 16 (16 also allows one row per
// grantor, so the options are folded per role); settings for every database from pg_db_role_setting. It reads one row
// past PRINCIPALS_MAX, so the core can say the list was cut, and keeps only the settings the contract can carry
// (review of #227): a custom one such as `ext.x$y` fails CONFIG_PARAMETER_PATTERN, and at most PRINCIPAL_CONFIG_MAX.

/** Roles with an oid below this are the ones initdb made (pg_read_all_data, …): FirstNormalObjectId. */
const FIRST_NORMAL_OID = 16384;
const OPTIONS_SINCE = 160000;

/** One row of principalsSql(), as `asJson` returns it. */
export interface PgRoleRow {
  name: string;
  can_login: boolean;
  superuser: boolean;
  createdb: boolean;
  createrole: boolean;
  inherit: boolean;
  replication: boolean;
  bypassrls: boolean;
  connection_limit: number;
  /** ISO 8601 UTC; null for none or infinity. */
  valid_until: string | null;
  built_in: boolean;
  member_of: DbPrincipal['memberOf'];
  /** `name=value` entries for every database. */
  config: string[];
}

const iso = (column: string): string =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

export function principalsSql(versionNumber: number | null): string {
  const options = (versionNumber ?? 0) >= OPTIONS_SINCE;
  const inherit = options ? 'bool_or(m.inherit_option)' : 'NULL::boolean';
  const set = options ? 'bool_or(m.set_option)' : 'NULL::boolean';
  return `SELECT r.rolname AS name, r.rolcanlogin AS can_login, r.rolsuper AS superuser,
  r.rolcreatedb AS createdb, r.rolcreaterole AS createrole, r.rolinherit AS inherit,
  r.rolreplication AS replication, r.rolbypassrls AS bypassrls, r.rolconnlimit AS connection_limit,
  CASE WHEN r.rolvaliduntil IS NULL OR r.rolvaliduntil = 'infinity' THEN NULL
    ELSE ${iso('r.rolvaliduntil')} END AS valid_until,
  r.oid < ${FIRST_NORMAL_OID} AS built_in,
  coalesce((SELECT json_agg(json_build_object('role', g.rolname, 'admin', x.admin, 'inherit', x.inherit, 'set', x.set)
      ORDER BY g.rolname)
    FROM (SELECT m.roleid, bool_or(m.admin_option) AS admin, ${inherit} AS inherit, ${set} AS set
      FROM pg_auth_members m WHERE m.member = r.oid GROUP BY m.roleid) x
    JOIN pg_roles g ON g.oid = x.roleid), '[]'::json) AS member_of,
  coalesce((SELECT s.setconfig FROM pg_db_role_setting s WHERE s.setrole = r.oid AND s.setdatabase = 0), '{}')
    AS config
FROM pg_roles r
ORDER BY r.rolname
LIMIT ${PRINCIPALS_MAX + 1}`;
}

/** `name=value`, split at the first `=`. */
function setting(entry: string): { parameter: string; value: string } {
  const at = entry.indexOf('=');
  return at < 0
    ? { parameter: entry, value: '' }
    : { parameter: entry.slice(0, at), value: entry.slice(at + 1) };
}

/** A role's settings the contract can carry: names it allows, at most PRINCIPAL_CONFIG_MAX. */
const carried = (entries: readonly string[]): { parameter: string; value: string }[] =>
  entries
    .map(setting)
    .filter(
      ({ parameter }) => parameter.length <= PRINCIPAL_NAME_MAX && CONFIG_PARAMETER_PATTERN.test(parameter),
    )
    .slice(0, PRINCIPAL_CONFIG_MAX);

export function toDbPrincipal(row: PgRoleRow): DbPrincipal {
  const config = carried(row.config);
  return {
    name: row.name,
    host: null,
    kind: row.can_login ? 'user' : 'role',
    canLogin: row.can_login,
    attributes: {
      superuser: row.superuser,
      createdb: row.createdb,
      createrole: row.createrole,
      inherit: row.inherit,
      replication: row.replication,
      // Not `bypassrls`: the conformance group takes any attribute key with "pass" in it for a password.
      ignoresRowSecurity: row.bypassrls,
      connectionLimit: row.connection_limit,
      validUntil: row.valid_until,
      builtIn: row.built_in,
    },
    memberOf: row.member_of,
    passwordExpiresAt: row.valid_until,
    locked: null,
    ...(config.length === 0 ? {} : { config }),
  };
}

export async function listPrincipals(catalog: Catalog, versionNumber: number | null): Promise<DbPrincipal[]> {
  return (await catalog.rows<PgRoleRow>(principalsSql(versionNumber))).map(toDbPrincipal);
}

/** The login role (session_user), which a SET ROLE in the connection's startup SQL doesn't change. */
export async function currentAccount(
  catalog: Catalog,
): Promise<{ principal: PrincipalRef; limitedBy: string | null }> {
  const [row] = await catalog.rows<{ name: string }>('SELECT session_user AS name');
  if (!row) throw suiteError('INTERNAL', 'Postgres answered session_user without a row');
  // pg_roles is readable by every role, so the list is never limited.
  return { principal: { name: row.name }, limitedBy: null };
}
