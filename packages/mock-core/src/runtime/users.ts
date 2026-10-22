import {
  PASSWORD_MASK,
  suiteError,
  type DbPrincipal,
  type ObjectRef,
  type PrincipalDraft,
  type PrincipalRef,
  type PrivilegeGrant,
  type SafetyReason,
  type SecurityCapabilities,
  type SecurityOperation,
  type StatementSummary,
} from '@suite/contracts';

import {
  fixtureGrants,
  fixturePrincipals,
  LIMITED_ACCOUNTS_LIST,
  type ServerEngine,
} from '../fixtures/admin';
import { literal, quoteIdentifier } from '../fixtures/engines';
import { MARIADB_SECURITY, MYSQL_SECURITY, POSTGRES_SECURITY } from '../fixtures/security';
import { hashString } from './random';
import { qualify } from './sql';
import type { MockState } from './state';

// users.* (WP 4.1 for WP 5.11): accounts and grants per connection, changed by users.apply. The mock builds only the
// display text of each statement, with passwords masked, and never the SQL that would carry them. Names and pattern
// parts are quoted; privileges and configuration parameters are written as the contract's patterns allow.
//
// WP 5.11 PR 1 (K2): the list marks the connection's own account (`current`); staging-shop's account can't read the
// account tables, so it sees only itself and its own grants (`limitedBy`). A password shows as PASSWORD_MASK, which
// isn't SQL. `{ name: 'public' }` is PUBLIC on Postgres, a schema grant with the pattern `*` is every table (or, for
// USAGE, every sequence) in it, revoking a grantable grant takes only its grant option, and a database or schema
// object scopes users.privileges to everything in it.

const MASK = PASSWORD_MASK;

interface Accounts {
  principals: DbPrincipal[];
  grants: PrivilegeGrant[];
}

const accounts = new WeakMap<MockState, Map<string, Accounts>>();

export function accountsOf(mock: MockState, connectionId: string, engine: ServerEngine): Accounts {
  let byConnection = accounts.get(mock);
  if (!byConnection) accounts.set(mock, (byConnection = new Map<string, Accounts>()));
  let found = byConnection.get(connectionId);
  if (!found)
    byConnection.set(
      connectionId,
      (found = { principals: fixturePrincipals(engine), grants: fixtureGrants(engine) }),
    );
  return found;
}

/** A principal as the engine writes it: `"name"` on Postgres, `'name'@'host'` on MySQL and MariaDB. */
function account(engine: ServerEngine, ref: { name: string; host?: string | null | undefined }): string {
  if (engine === 'postgres') return ref.name === 'public' ? 'PUBLIC' : quoteIdentifier(engine, ref.name);
  const host = ref.host === undefined || ref.host === null ? '' : `@${literal(engine, ref.host)}`;
  return `${literal(engine, ref.name)}${host}`;
}

/** A grant pattern (GRANT_OBJECT_PATTERN): each part quoted, except `*`. */
const patternSql = (engine: ServerEngine, pattern: string): string =>
  pattern
    .split('.')
    .map((part) => (part === '*' ? part : quoteIdentifier(engine, part)))
    .join('.');

function target(engine: ServerEngine, grant: PrivilegeGrant): string {
  const { object } = grant;
  if (engine === 'postgres' && object.kind === 'schema' && object.name !== null && object.pattern === '*')
    return `ALL ${grant.privilege === 'USAGE' ? 'SEQUENCES' : 'TABLES'} IN SCHEMA ${quoteIdentifier(engine, object.name)}`;
  if (object.kind === 'object')
    return `${engine === 'postgres' ? 'TABLE ' : ''}${qualify(engine, object.ref)}`;
  if (object.kind === 'global') return engine === 'postgres' ? 'ALL TABLES IN SCHEMA public' : '*.*';
  if (object.pattern !== null) return patternSql(engine, object.pattern);
  const name = quoteIdentifier(engine, object.name ?? '');
  return engine === 'postgres' ? `${object.kind.toUpperCase()} ${name}` : `${name}.*`;
}

const PG_FLAGS: [string, string][] = [
  ['superuser', 'SUPERUSER'],
  ['createdb', 'CREATEDB'],
  ['createrole', 'CREATEROLE'],
  ['inherit', 'INHERIT'],
  ['replication', 'REPLICATION'],
  ['ignoresRowSecurity', 'BYPASSRLS'],
];
const MYSQL_LIMITS: [string, string][] = [
  ['maxQueriesPerHour', 'MAX_QUERIES_PER_HOUR'],
  ['maxUpdatesPerHour', 'MAX_UPDATES_PER_HOUR'],
  ['maxConnectionsPerHour', 'MAX_CONNECTIONS_PER_HOUR'],
  ['maxUserConnections', 'MAX_USER_CONNECTIONS'],
];

/** An attribute change as the drivers write it: one `ALTER ROLE … WITH` on Postgres; limits, then the lifetime, on MySQL. */
function alterDisplay(
  engine: ServerEngine,
  who: string,
  patch: Partial<Pick<PrincipalDraft, 'canLogin' | 'attributes'>>,
): string[] {
  const attributes = patch.attributes ?? {};
  const has = (key: string) => key in attributes;
  if (engine === 'postgres') {
    const parts = [
      ...(patch.canLogin === undefined ? [] : [patch.canLogin ? 'LOGIN' : 'NOLOGIN']),
      ...PG_FLAGS.filter(([key]) => has(key)).map(([key, word]) =>
        attributes[key] === true ? word : `NO${word}`,
      ),
      ...(has('connectionLimit') ? [`CONNECTION LIMIT ${String(attributes['connectionLimit'] ?? -1)}`] : []),
      ...(has('validUntil')
        ? [`VALID UNTIL ${literal(engine, String(attributes['validUntil'] ?? 'infinity'))}`]
        : []),
    ];
    return parts.length === 0 ? [] : [`ALTER ROLE ${who} WITH ${parts.join(' ')}`];
  }
  const limits = MYSQL_LIMITS.filter(([key]) => has(key)).map(
    ([key, word]) => `${word} ${String(attributes[key] ?? 0)}`,
  );
  const lifetime = attributes['passwordLifetimeDays'];
  return [
    ...(patch.canLogin === undefined
      ? []
      : [`ALTER USER ${who} ACCOUNT ${patch.canLogin ? 'UNLOCK' : 'LOCK'}`]),
    ...(limits.length === 0 ? [] : [`ALTER USER ${who} WITH ${limits.join(' ')}`]),
    ...(has('passwordLifetimeDays')
      ? [
          `ALTER USER ${who} PASSWORD EXPIRE ${typeof lifetime === 'number' ? `INTERVAL ${lifetime} DAY` : 'DEFAULT'}`,
        ]
      : []),
  ];
}

/** The display text of the statements an operation runs. */
export function securityDisplay(engine: ServerEngine, op: SecurityOperation): string[] {
  const pg = engine === 'postgres';
  switch (op.kind) {
    case 'createPrincipal': {
      const { name, host, canLogin, password } = op.principal;
      const who = account(engine, { name, host });
      const secret = password === undefined ? '' : pg ? ` PASSWORD ${MASK}` : ` IDENTIFIED BY ${MASK}`;
      return [
        pg
          ? `CREATE ROLE ${who} WITH ${canLogin ? 'LOGIN' : 'NOLOGIN'}${secret}`
          : `CREATE USER ${who}${secret}`,
      ];
    }
    case 'alterPrincipal': {
      const who = account(engine, op);
      const statements = alterDisplay(engine, who, op.patch);
      if (op.patch.name !== undefined && op.patch.name !== op.name)
        statements.push(
          pg
            ? `ALTER ROLE ${who} RENAME TO ${quoteIdentifier(engine, op.patch.name)}`
            : `RENAME USER ${who} TO ${account(engine, { name: op.patch.name, host: op.host })}`,
        );
      return statements;
    }
    case 'dropPrincipal': {
      const who = account(engine, op);
      if (!pg) return [`DROP USER ${who}`];
      return [
        ...(op.reassignTo === undefined
          ? []
          : [`REASSIGN OWNED BY ${who} TO ${quoteIdentifier(engine, op.reassignTo)}`]),
        ...(op.dropOwned ? [`DROP OWNED BY ${who}`] : []),
        `DROP ROLE ${who}`,
      ];
    }
    case 'grant':
    case 'revoke':
      // A privilege is a keyword (PRIVILEGE_PATTERN), which no dialect quotes.
      return op.grants.map((grant) => {
        const on = `${grant.privilege} ON ${target(engine, grant)}`;
        const who = account(engine, grant.principal);
        if (op.kind === 'grant') return `GRANT ${on} TO ${who}${grant.grantable ? ' WITH GRANT OPTION' : ''}`;
        if (!grant.grantable) return `REVOKE ${on} FROM ${who}`;
        // The grant option alone: Postgres names it before the privilege, MySQL and MariaDB in place of it.
        return pg
          ? `REVOKE GRANT OPTION FOR ${on} FROM ${who}`
          : `REVOKE GRANT OPTION ON ${target(engine, grant)} FROM ${who}`;
      });
    case 'grantRole':
    case 'revokeRole': {
      const role = account(engine, op.role);
      const member = account(engine, op.member);
      return [op.kind === 'grantRole' ? `GRANT ${role} TO ${member}` : `REVOKE ${role} FROM ${member}`];
    }
    case 'setPassword': {
      const who = account(engine, op);
      return [pg ? `ALTER ROLE ${who} WITH PASSWORD ${MASK}` : `ALTER USER ${who} IDENTIFIED BY ${MASK}`];
    }
    case 'setConfig': {
      if (!pg) throw suiteError('UNSUPPORTED', 'MySQL accounts have no per-account settings.');
      const who = account(engine, op);
      // A dotted parameter (CONFIG_PARAMETER_PATTERN), quoted part by part.
      const parameter = op.parameter
        .split('.')
        .map((part) => quoteIdentifier(engine, part))
        .join('.');
      return [
        op.value === null
          ? `ALTER ROLE ${who} RESET ${parameter}`
          : `ALTER ROLE ${who} SET ${parameter} = ${literal(engine, op.value)}`,
      ];
    }
  }
}

const same = (principal: DbPrincipal, ref: { name: string; host?: string | null | undefined }): boolean =>
  principal.name === ref.name && (ref.host === undefined || ref.host === null || principal.host === ref.host);

const sameRef = (a: PrincipalRef, b: PrincipalRef): boolean =>
  a.name === b.name && (a.host ?? null) === (b.host ?? null);

const sameGrant = (a: PrivilegeGrant, b: PrivilegeGrant): boolean =>
  sameRef(a.principal, b.principal) &&
  a.privilege === b.privilege &&
  JSON.stringify(a.object) === JSON.stringify(b.object);

/** Applies an operation to the mock's accounts, as the server would. Errors name accounts, never a password. */
export function applySecurity(found: Accounts, op: SecurityOperation): void {
  const named = (ref: { name: string; host?: string | null | undefined }): DbPrincipal => {
    const principal = found.principals.find((p) => same(p, ref));
    if (!principal)
      throw suiteError('QUERY_ERROR', `Role "${ref.name}" does not exist`, { engineCode: '42704' });
    return principal;
  };
  switch (op.kind) {
    case 'createPrincipal': {
      const { name, host, kind, canLogin, attributes } = op.principal;
      if (found.principals.some((p) => same(p, { name, host })))
        throw suiteError('QUERY_ERROR', `Role "${name}" already exists`, { engineCode: '42710' });
      found.principals.push({
        name,
        host: host ?? null,
        kind,
        canLogin,
        attributes: { ...attributes },
        memberOf: [],
        passwordExpiresAt: null,
        locked: null,
      });
      return;
    }
    case 'alterPrincipal': {
      const { attributes, ...rest } = op.patch;
      const principal = Object.assign(named(op), rest);
      if (attributes) principal.attributes = { ...principal.attributes, ...attributes };
      return;
    }
    case 'dropPrincipal':
      named(op);
      found.principals = found.principals.filter((p) => !same(p, op));
      found.grants = found.grants.filter((g) => !sameRef(g.principal, { name: op.name, host: op.host }));
      return;
    case 'grant':
    case 'revoke':
      for (const grant of op.grants) {
        const existing = found.grants.find((g) => sameGrant(g, grant));
        if (op.kind === 'grant') {
          if (!existing) found.grants.push(structuredClone(grant));
          else if (grant.grantable) existing.grantable = true;
        } else if (existing && grant.grantable) existing.grantable = false;
        else if (existing) found.grants.splice(found.grants.indexOf(existing), 1);
      }
      return;
    case 'grantRole':
    case 'revokeRole': {
      named(op.role);
      const member = named(op.member);
      member.memberOf = member.memberOf.filter((m) => m.role !== op.role.name);
      if (op.kind === 'grantRole')
        member.memberOf.push({
          role: op.role.name,
          admin: op.admin ?? false,
          inherit: op.inherit ?? true,
          set: op.set ?? true,
        });
      return;
    }
    case 'setPassword':
      named(op);
      return;
    case 'setConfig': {
      const principal = named(op);
      const config = (principal.config ?? []).filter((entry) => entry.parameter !== op.parameter);
      if (op.value !== null) config.push({ parameter: op.parameter, value: op.value });
      principal.config = config;
      return;
    }
  }
}

/** Whether a grant is on `ref`, or, for a database or schema, on it or anything in it. */
function within(grant: PrivilegeGrant, ref: ObjectRef): boolean {
  const { object } = grant;
  switch (ref.kind) {
    case 'database':
      if (object.kind === 'database') return object.name === ref.name || object.pattern !== null;
      if (object.kind === 'schema') return (object.database ?? ref.name) === ref.name;
      return object.kind === 'global' || (object.kind === 'object' && object.ref.database === ref.name);
    case 'schema':
      if (object.kind === 'schema') return object.name === ref.name;
      return object.kind === 'object' && object.ref.schema === ref.name;
    default:
      return object.kind === 'object' && object.ref.name === ref.name && object.ref.schema === ref.schema;
  }
}

/** The grants `users.privileges` filters to. */
export function grantsFor(
  found: Accounts,
  principal: PrincipalRef | undefined,
  object: ObjectRef | undefined,
): PrivilegeGrant[] {
  return found.grants.filter(
    (grant) =>
      (principal === undefined || sameRef(grant.principal, principal)) &&
      (object === undefined || within(grant, object)),
  );
}

/**
 * What the connection's account sees (WP 5.11 K2): every account with its own marked `current`, or, for an account that
 * can't read the account tables, itself and its own grants, with the privilege it lacks.
 */
export function visibleAccounts(
  mock: MockState,
  connectionId: string,
  engine: ServerEngine,
): { accounts: Accounts; limitedBy: string | null } {
  const found = accountsOf(mock, connectionId, engine);
  const user = mock.connection(connectionId).user;
  const own = (principal: DbPrincipal): boolean =>
    principal.name === user && (principal.host === null || principal.host === '%');
  const marked = found.principals.map((principal) =>
    own(principal) ? { ...principal, current: true } : principal,
  );
  const limited = LIMITED_ACCOUNTS_LIST[engine];
  if (limited === null || limited.user !== user)
    return { accounts: { ...found, principals: marked }, limitedBy: null };
  return {
    accounts: {
      principals: marked.filter(own),
      grants: found.grants.filter((grant) => grant.principal.name === user),
    },
    limitedBy: limited.privilege,
  };
}

// WP 5.11 PR 4: as the core decides (packages/core/src/users/{classify,own}.ts). A copy, as the mock can't import the
// core: each operation's risk on top of the classifier's, and no destructive change to the connection's own account
// but a new password.

const SECURITY: Record<ServerEngine, SecurityCapabilities> = {
  postgres: POSTGRES_SECURITY,
  mysql: MYSQL_SECURITY,
  mariadb: MARIADB_SECURITY,
};

export const securityOf = (engine: ServerEngine): SecurityCapabilities => SECURITY[engine];

function narrows(
  op: Extract<SecurityOperation, { kind: 'alterPrincipal' }>,
  security: SecurityCapabilities,
): boolean {
  const { name, canLogin, attributes, host, kind } = op.patch as Partial<PrincipalDraft>;
  if (
    (name !== undefined && name !== op.name) ||
    canLogin === false ||
    host !== undefined ||
    kind !== undefined
  )
    return true;
  return Object.entries(attributes ?? {}).some(([key, value]) => {
    const spec = security.attributes.find((attribute) => attribute.key === key);
    if (spec?.kind === 'boolean') return value !== true;
    if (spec?.kind === 'integer') return spec.unlimited === undefined || value !== spec.unlimited;
    if (spec?.kind === 'timestamp') return value !== null;
    return true;
  });
}

function risk(
  op: SecurityOperation,
  security: SecurityCapabilities,
): { destructive: boolean; reasons: SafetyReason[] } {
  switch (op.kind) {
    case 'alterPrincipal':
      return narrows(op, security)
        ? { destructive: true, reasons: ['revokesAccess'] }
        : { destructive: false, reasons: [] };
    case 'grantRole':
      return op.admin === false || op.inherit === false || op.set === false
        ? { destructive: true, reasons: ['revokesAccess'] }
        : { destructive: false, reasons: [] };
    case 'setPassword':
    case 'revoke':
    case 'revokeRole':
      return { destructive: true, reasons: ['revokesAccess'] };
    case 'dropPrincipal':
      return { destructive: true, reasons: op.dropOwned ? ['drop', 'dataLoss'] : ['drop'] };
    default:
      return { destructive: false, reasons: [] };
  }
}

/** The summaries of a batch's statements with each operation's risk raised on top; `of[i]` is statement i's op. */
export function withRisk(
  summaries: StatementSummary[],
  of: number[],
  ops: readonly SecurityOperation[],
  engine: ServerEngine,
): StatementSummary[] {
  return summaries.map((summary, index) => {
    const op = ops[of[index] ?? -1];
    const raised = op
      ? risk(op, securityOf(engine))
      : { destructive: true, reasons: ['revokesAccess' as const] };
    const { classification } = summary;
    return {
      ...summary,
      classification: {
        ...classification,
        kind: classification.kind === 'read' ? 'ddl' : classification.kind,
        destructive: classification.destructive || raised.destructive,
        reasons: [...new Set([...classification.reasons, ...raised.reasons])],
      },
    };
  });
}

/** Whether `ref` is the connection's own account: its user, at % or no host where accounts have hosts. */
function isOwn(
  mock: MockState,
  connectionId: string,
  engine: ServerEngine,
  ref: { name: string; host?: string | null | undefined },
): boolean {
  const named = ref.name === mock.connection(connectionId).user;
  return securityOf(engine).hosts ? named && (ref.host ?? '%') === '%' : named;
}

function targets(op: SecurityOperation): { name: string; host?: string | undefined }[] {
  if (op.kind === 'alterPrincipal' || op.kind === 'dropPrincipal' || op.kind === 'setPassword') return [op];
  if (op.kind === 'setConfig') return [{ name: op.name }];
  if (op.kind === 'revoke') return op.grants.map((grant) => grant.principal);
  if (op.kind === 'grantRole' || op.kind === 'revokeRole') return [op.member];
  return [];
}

/** Settings that, on the own account, stop its sessions working (the core also checks short timeouts). */
const LOCKING_SETTINGS = new Set(['default_transaction_read_only', 'role', 'session_authorization']);

/**
 * Refuses a destructive change to the connection's own account, a new password apart, an empty password and a
 * setting that stops its sessions working (INVALID_INPUT ownAccount).
 */
export function checkOwnAccount(
  mock: MockState,
  connectionId: string,
  engine: ServerEngine,
  ops: readonly SecurityOperation[],
): void {
  for (const op of ops) {
    if (!targets(op).some((target) => isOwn(mock, connectionId, engine, target))) continue;
    const refused =
      op.kind === 'setPassword'
        ? op.password === ''
        : op.kind === 'setConfig'
          ? op.value !== null && LOCKING_SETTINGS.has(op.parameter.toLowerCase())
          : risk(op, securityOf(engine)).destructive;
    if (refused)
      throw suiteError('INVALID_INPUT', "These changes would lock this connection's own account out.", {
        hint: 'Use another account to change it.',
        data: { reason: 'ownAccount' },
      });
  }
}

export function ownAccountWarnings(
  mock: MockState,
  connectionId: string,
  engine: ServerEngine,
  ops: readonly SecurityOperation[],
): string[] {
  return ops.some((op) => op.kind === 'setPassword' && isOwn(mock, connectionId, engine, op))
    ? ['The saved connection still uses the old password: update it in the connection’s settings.']
    : [];
}

/** A digest of the operations, passwords included, so a token covers them without the mock keeping a password. */
export const operationsDigest = (ops: readonly SecurityOperation[]): string =>
  String(hashString(JSON.stringify(ops)));
