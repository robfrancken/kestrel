import {
  GRANTS_MAX,
  PRIVILEGE_PATTERN,
  type ObjectRef,
  type PrincipalRef,
  type PrivilegeGrant,
} from '@suite/contracts';

import { lit, type TextRow } from '../introspect/catalog';
import type { Flavor } from '../flavor';
import type { Run } from './principals';

// DriverDescriptor.privileges on MySQL and MariaDB (WP 5.11 plan §2.2 and §2.3): information_schema's USER_PRIVILEGES
// (global, dynamic privileges included, without the USAGE that means none), SCHEMA_PRIVILEGES and TABLE_PRIVILEGES.
// They show every account's grants to an account that can read the mysql database, and only its own otherwise. A
// grantee is `'user'@'host'`, or `'role'` for a MariaDB role. A database name with an unescaped `%` or `_` is a
// pattern while wildcards mean wildcards (partial_revokes off, and always on MariaDB); `shop\_db` is then the name
// `shop_db`. A database scope brings the global and every pattern grant too, which apply there. Names are hex
// literals, so they read the same under every sql_mode. Column and routine privileges aren't listed (Q7).

/** One row of privilegesSql(), read from its cells. */
export interface GrantRow {
  level: 'global' | 'database' | 'object';
  database: string | null;
  name: string | null;
  /** information_schema.TABLES.TABLE_TYPE; null when the table doesn't exist (MySQL allows a grant on one). */
  tableType: string | null;
  grantee: string;
  privilege: string;
  grantable: boolean;
}

/** A MariaDB grantee with no host is a role; MySQL's default host is `%`. */
function granteesOf(principal: PrincipalRef, flavor: Flavor): string[] {
  const quote = (text: string) => `'${text}'`;
  if (principal.host !== undefined) return [`${quote(principal.name)}@${quote(principal.host)}`];
  return flavor === 'mariadb'
    ? [quote(principal.name), `${quote(principal.name)}@''`]
    : [`${quote(principal.name)}@'%'`];
}

/** The database an object ref is in: its own, else the session's. */
const databaseSql = (database: string | null): string => (database === null ? 'DATABASE()' : lit(database));

export function privilegesSql(
  scope: { principal?: PrincipalRef; object?: ObjectRef },
  flavor: Flavor,
): string {
  const { principal, object } = scope;
  const grantee = (column: string): string =>
    principal ? ` AND ${column} IN (${granteesOf(principal, flavor).map(lit).join(', ')})` : '';
  const container = object?.kind === 'database' || object?.kind === 'schema';
  const parts: string[] = [];
  if (object === undefined || container) {
    parts.push(`SELECT 'global', NULL, NULL, NULL, GRANTEE, PRIVILEGE_TYPE, IS_GRANTABLE
  FROM information_schema.USER_PRIVILEGES WHERE PRIVILEGE_TYPE <> 'USAGE'${grantee('GRANTEE')}`);
    parts.push(`SELECT 'database', TABLE_SCHEMA, NULL, NULL, GRANTEE, PRIVILEGE_TYPE, IS_GRANTABLE
  FROM information_schema.SCHEMA_PRIVILEGES WHERE 1 = 1${grantee('GRANTEE')}`);
  }
  let where = grantee('p.GRANTEE');
  if (container) where += ` AND p.TABLE_SCHEMA = ${lit(object.name)}`;
  else if (object)
    where += ` AND p.TABLE_SCHEMA = ${databaseSql(object.database)} AND p.TABLE_NAME = ${lit(object.name)}`;
  parts.push(`SELECT 'object', p.TABLE_SCHEMA, p.TABLE_NAME, t.TABLE_TYPE, p.GRANTEE, p.PRIVILEGE_TYPE, p.IS_GRANTABLE
  FROM information_schema.TABLE_PRIVILEGES p
  LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = p.TABLE_SCHEMA AND t.TABLE_NAME = p.TABLE_NAME
  WHERE 1 = 1${where}`);
  return `${parts.join('\nUNION ALL\n')}\nORDER BY 1, 2, 3, 5, 6\nLIMIT ${GRANTS_MAX + 1}`;
}

/** `'user'@'host'` → { name, host }; `'role'` (or `'role'@''`) → { name }. */
export function parseGrantee(grantee: string): PrincipalRef {
  const at = grantee.lastIndexOf("'@'");
  const unquote = (text: string) => text.replace(/^'/, '').replace(/'$/, '');
  if (at < 0) return { name: unquote(grantee) };
  const name = unquote(grantee.slice(0, at + 1));
  const host = unquote(grantee.slice(at + 2));
  return host === '' ? { name } : { name, host };
}

/** Whether a database name in a grant holds a `%` or `_` that isn't escaped with a backslash. */
const hasWildcard = (name: string): boolean => /(?:^|[^\\])(?:\\\\)*[%_]/.test(name);
const unescape = (name: string): string => name.replace(/\\([\\%_])/g, '$1');

const KIND_OF_TYPE: Record<string, ObjectRef['kind']> = {
  VIEW: 'view',
  'SYSTEM VIEW': 'view',
  SEQUENCE: 'sequence',
};

export function toPrivilegeGrant(row: GrantRow, partialRevokes: boolean): PrivilegeGrant {
  const base = {
    principal: parseGrantee(row.grantee),
    privilege: row.privilege,
    grantable: row.grantable,
    grantor: null,
  };
  if (row.level === 'global') return { ...base, object: { kind: 'global', name: null, pattern: null } };
  const database = row.database ?? '';
  if (row.level === 'database') {
    if (partialRevokes) return { ...base, object: { kind: 'database', name: database, pattern: null } };
    return hasWildcard(database)
      ? { ...base, object: { kind: 'database', name: null, pattern: database } }
      : { ...base, object: { kind: 'database', name: unescape(database), pattern: null } };
  }
  const kind = (row.tableType !== null && KIND_OF_TYPE[row.tableType]) || 'table';
  return {
    ...base,
    object: {
      kind: 'object',
      ref: { connectionId: '', database: row.database, schema: null, name: row.name ?? '', kind },
    },
  };
}

const grantRow = (cells: TextRow): GrantRow => ({
  level: (cells[0] ?? 'object') as GrantRow['level'],
  database: cells[1] ?? null,
  name: cells[2] ?? null,
  tableType: cells[3] ?? null,
  grantee: cells[4] ?? '',
  privilege: cells[5] ?? '',
  grantable: cells[6] === 'YES',
});

/** A grant pattern's parts: `%` any run of characters, `_` one, anything else (or `\\x`) itself. */
type PatternToken = '%' | '_' | { literal: string };

function patternTokens(pattern: string): PatternToken[] {
  const chars = Array.from(pattern);
  const tokens: PatternToken[] = [];
  for (let i = 0; i < chars.length; i++) {
    const char = chars[i] ?? '';
    if (char === '\\' && i + 1 < chars.length) tokens.push({ literal: chars[++i] ?? '' });
    else if (char === '%' || char === '_') tokens.push(char);
    else tokens.push({ literal: char });
  }
  return tokens;
}

/**
 * Whether a grant's database pattern matches `database`: `%` any run of characters, `_` one, `\\x` the x itself. Grant
 * rows come from the server, so this never backtracks more than once per character: a `%` remembers where it started
 * and only the last one is retried, which keeps `%a%a%a…` linear in the name for each `%`.
 */
export function patternMatches(pattern: string, database: string): boolean {
  const tokens = patternTokens(pattern);
  const text = Array.from(database);
  let p = 0;
  let t = 0;
  let star = -1;
  let resume = 0;
  while (t < text.length) {
    const token = tokens[p];
    if (token === '%') {
      star = p++;
      resume = t;
    } else if (token !== undefined && (token === '_' || token.literal === text[t])) {
      p++;
      t++;
    } else if (star >= 0) {
      p = star + 1;
      t = ++resume;
    } else return false;
  }
  while (tokens[p] === '%') p++;
  return p === tokens.length;
}

/** The grant is on `database`, or is one that applies there (global, or a pattern that matches it). */
function appliesIn(grant: PrivilegeGrant, database: string): boolean {
  const { object } = grant;
  if (object.kind !== 'database') return true;
  return object.pattern !== null ? patternMatches(object.pattern, database) : object.name === database;
}

/** The grantee is exactly `principal` (information_schema compares names without case). */
const isGrantee = (grant: PrivilegeGrant, principal: PrincipalRef, flavor: Flavor): boolean =>
  grant.principal.name === principal.name &&
  (grant.principal.host ?? null) === (principal.host ?? (flavor === 'mariadb' ? null : '%'));

export async function listPrivileges(
  run: Run,
  flavor: Flavor,
  partialRevokes: boolean | null,
  scope: { principal?: PrincipalRef; object?: ObjectRef },
): Promise<PrivilegeGrant[]> {
  const { principal, object } = scope;
  const rows = (await run(privilegesSql(scope, flavor))).map(grantRow);
  return rows
    .filter((row) => PRIVILEGE_PATTERN.test(row.privilege))
    .map((row) => toPrivilegeGrant(row, partialRevokes === true))
    .filter(
      (grant) =>
        (principal === undefined || isGrantee(grant, principal, flavor)) &&
        (object === undefined ||
          (object.kind !== 'database' && object.kind !== 'schema') ||
          appliesIn(grant, object.name)),
    );
}
