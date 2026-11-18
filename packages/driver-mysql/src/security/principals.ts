import {
  PRINCIPALS_MAX,
  isSuiteError,
  suiteError,
  type DbPrincipal,
  type PrincipalRef,
} from '@suite/contracts';

import type { TextRow } from '../introspect/catalog';
import type { Flavor } from '../flavor';

// DriverDescriptor.principals and currentAccount on MySQL and MariaDB (WP 5.11 plan §2.2): MySQL's mysql.user, never
// its authentication_string (only `authentication_string = ''`, a boolean), and the role grants from mysql.role_edges.
// MariaDB 10.4 and later keep accounts in mysql.global_priv, a JSON document per account (mysql.user is a view over it
// without the lock and password-lifetime columns), so its fields are read one by one with JSON_VALUE, the
// authentication string again only as `<> ''`; its role grants come from mysql.roles_mapping. On MySQL a role is an
// account: one granted to another account, or one CREATE ROLE made (locked, with no password). On MariaDB it is
// `is_role`, with no host. An account that can't read the accounts table (error 1142) is shown only itself, and
// currentAccount says what it lacks.

/** Runs one catalog statement, every cell as text. */
export type Run = (sql: string) => Promise<TextRow[]>;

/** One row of principalsSql(), read from its cells. */
export interface AccountRow {
  user: string;
  host: string;
  plugin: string | null;
  locked: boolean;
  expired: boolean;
  /** Days; 0 for never, null for the server's default. */
  lifetime: number | null;
  /** Seconds since the epoch. */
  lastChanged: number | null;
  maxQuestions: number;
  maxUpdates: number;
  maxConnections: number;
  maxUserConnections: number;
  noPassword: boolean;
  /** @@default_password_lifetime, in days. */
  defaultLifetime: number;
  /** MariaDB's is_role; null on MySQL. */
  isRole: boolean | null;
}

/** A role granted to an account (or, on MariaDB, to a role, whose host is empty). */
export interface RoleEdge {
  role: string;
  roleHost: string;
  member: string;
  memberHost: string;
  admin: boolean;
}

/** The table the account list reads, and so the privilege a limited account lacks. */
const ACCOUNTS_TABLE: Record<Flavor, string> = { mysql: 'mysql.user', mariadb: 'mysql.global_priv' };
export const limitedBy = (flavor: Flavor): string => `SELECT on ${ACCOUNTS_TABLE[flavor]}`;
/** Table access denied (1142), or access denied to the mysql database (1044). */
const ACCESS_DENIED = new Set(['1142', '1044']);
const DAY_SECONDS = 86_400;
const BUILT_IN = /^(?:mysql|mariadb)\./;

/** One field of a MariaDB account's Priv document. */
const priv = (key: string): string => `JSON_VALUE(g.Priv, '$.${key}')`;

export function principalsSql(flavor: Flavor): string {
  if (flavor === 'mariadb')
    // password_last_changed 0 means expired; password_lifetime missing or -1 means the server's default.
    return `SELECT g.User, g.Host, ${priv('plugin')}, ${priv('account_locked')} = 'true',
  ${priv('password_last_changed')} = '0', NULLIF(${priv('password_lifetime')}, '-1'),
  ${priv('password_last_changed')}, ${priv('max_questions')}, ${priv('max_updates')},
  ${priv('max_connections')}, ${priv('max_user_connections')},
  COALESCE(${priv('authentication_string')}, '') = '', @@default_password_lifetime, ${priv('is_role')} = 'true'
FROM mysql.global_priv g
ORDER BY g.User, g.Host
LIMIT ${PRINCIPALS_MAX + 1}`;
  return `SELECT u.User, u.Host, u.plugin, u.account_locked, u.password_expired, u.password_lifetime,
  UNIX_TIMESTAMP(u.password_last_changed), u.max_questions, u.max_updates, u.max_connections,
  u.max_user_connections, u.authentication_string = '', @@default_password_lifetime, NULL
FROM mysql.user u
ORDER BY u.User, u.Host
LIMIT ${PRINCIPALS_MAX + 1}`;
}

const EDGES_SQL: Record<Flavor, string> = {
  mysql: 'SELECT FROM_USER, FROM_HOST, TO_USER, TO_HOST, WITH_ADMIN_OPTION FROM mysql.role_edges',
  mariadb: "SELECT Role, '', User, Host, Admin_option FROM mysql.roles_mapping",
};

const CURRENT_SQL = 'SELECT CURRENT_USER()';
const probeSql = (flavor: Flavor): string => `SELECT 1 FROM ${ACCOUNTS_TABLE[flavor]} LIMIT 0`;

const yes = (cell: string | null | undefined): boolean => cell === 'Y' || cell === '1';
const count = (cell: string | null | undefined): number => Number(cell ?? 0) || 0;
const orNull = (cell: string | null | undefined): number | null =>
  cell === null || cell === undefined || cell === '' ? null : Number(cell);

function accountRow(cells: TextRow): AccountRow {
  return {
    user: cells[0] ?? '',
    host: cells[1] ?? '',
    plugin: cells[2] ?? null,
    locked: yes(cells[3]),
    expired: yes(cells[4]),
    lifetime: orNull(cells[5]),
    lastChanged: orNull(cells[6]),
    maxQuestions: count(cells[7]),
    maxUpdates: count(cells[8]),
    maxConnections: count(cells[9]),
    maxUserConnections: count(cells[10]),
    noPassword: yes(cells[11]),
    defaultLifetime: count(cells[12]),
    isRole: cells[13] === null || cells[13] === undefined ? null : yes(cells[13]),
  };
}

const edgeRow = (cells: TextRow): RoleEdge => ({
  role: cells[0] ?? '',
  roleHost: cells[1] ?? '',
  member: cells[2] ?? '',
  memberHost: cells[3] ?? '',
  admin: yes(cells[4]),
});

const iso = (seconds: number): string => new Date(seconds * 1000).toISOString();

/** When the account's password expires: when it last changed if it has, else that plus its lifetime. */
function expiresAt(row: AccountRow): string | null {
  if (row.lastChanged === null) return null;
  if (row.expired) return iso(row.lastChanged);
  const lifetime = row.lifetime ?? row.defaultLifetime;
  return lifetime > 0 ? iso(row.lastChanged + lifetime * DAY_SECONDS) : null;
}

export function toDbPrincipal(row: AccountRow, edges: readonly RoleEdge[], flavor: Flavor): DbPrincipal {
  const role =
    flavor === 'mariadb'
      ? row.isRole === true
      : edges.some((edge) => edge.role === row.user && edge.roleHost === row.host) ||
        (row.locked && row.noPassword);
  // A MariaDB role's host is empty, as is the member host of the roles granted to it.
  const host = flavor === 'mariadb' && role ? null : row.host;
  return {
    name: row.user,
    host,
    kind: role ? 'role' : 'user',
    canLogin: !role && !row.locked,
    attributes: {
      plugin: row.plugin,
      maxQueriesPerHour: row.maxQuestions,
      maxUpdatesPerHour: row.maxUpdates,
      maxConnectionsPerHour: row.maxConnections,
      maxUserConnections: row.maxUserConnections,
      expiresAfterDays: row.lifetime,
      builtIn: row.host === 'localhost' && BUILT_IN.test(row.user),
    },
    memberOf: edges
      .filter((edge) => edge.member === row.user && edge.memberHost === row.host)
      .map((edge) => ({ role: edge.role, admin: edge.admin, inherit: null, set: null })),
    passwordExpiresAt: role ? null : expiresAt(row),
    locked: row.locked,
  };
}

/** Whether `error` is the server refusing to show the mysql database's tables. */
const isAccessDenied = (error: unknown): boolean =>
  isSuiteError(error) && error.engineCode !== undefined && ACCESS_DENIED.has(error.engineCode);

/** `user@host`, split at the last `@` (a user name may hold one; a host can't). */
function splitAccount(text: string): PrincipalRef {
  const at = text.lastIndexOf('@');
  return at < 0 ? { name: text } : { name: text.slice(0, at), host: text.slice(at + 1) };
}

async function signedInAs(run: Run): Promise<PrincipalRef> {
  const [row] = await run(CURRENT_SQL);
  const text = row?.[0];
  if (typeof text !== 'string')
    throw suiteError('INTERNAL', 'The server answered CURRENT_USER() without a row');
  return splitAccount(text);
}

export async function listPrincipals(run: Run, flavor: Flavor): Promise<DbPrincipal[]> {
  let rows: AccountRow[];
  try {
    rows = (await run(principalsSql(flavor))).map(accountRow);
  } catch (error) {
    if (!isAccessDenied(error)) throw error;
    const own = await signedInAs(run);
    return [
      {
        name: own.name,
        host: own.host ?? null,
        kind: 'user',
        canLogin: true,
        attributes: {},
        memberOf: [],
        passwordExpiresAt: null,
        locked: null,
      },
    ];
  }
  const edges = await run(EDGES_SQL[flavor]).then(
    (cells) => cells.map(edgeRow),
    (error: unknown) => {
      if (isAccessDenied(error)) return [];
      throw error;
    },
  );
  return rows.map((row) => toDbPrincipal(row, edges, flavor));
}

/** The account the session signs in as (CURRENT_USER()), and what keeps it from listing every account. */
export async function currentAccount(
  run: Run,
  flavor: Flavor,
): Promise<{ principal: PrincipalRef; limitedBy: string | null }> {
  const principal = await signedInAs(run);
  const limited = await run(probeSql(flavor)).then(
    () => null,
    (error: unknown) => {
      if (isAccessDenied(error)) return limitedBy(flavor);
      throw error;
    },
  );
  return { principal, limitedBy: limited };
}
