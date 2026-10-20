import {
  suiteError,
  type DbPrincipal,
  type PrincipalRef,
  type PrivilegeGrant,
  type SecurityOperation,
} from '@suite/contracts';

import { fixtureGrants, fixturePrincipals, type ServerEngine } from '../fixtures/admin';
import { literal, quoteIdentifier } from '../fixtures/engines';
import { qualify } from './sql';
import type { MockState } from './state';

// users.* (WP 4.1 for WP 5.11): accounts and grants per connection, changed by users.apply. The mock builds only the
// display text of each statement, with passwords masked, and never the SQL that would carry them. Names and pattern
// parts are quoted; privileges and configuration parameters are written as the contract's patterns allow.

const MASK = "'********'";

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
  if (engine === 'postgres') return quoteIdentifier(engine, ref.name);
  const host = ref.host === undefined || ref.host === null ? '' : `@${literal(engine, ref.host)}`;
  return `${literal(engine, ref.name)}${host}`;
}

/** A grant pattern (GRANT_OBJECT_PATTERN): each part quoted, except `*`. */
const patternSql = (engine: ServerEngine, pattern: string): string =>
  pattern
    .split('.')
    .map((part) => (part === '*' ? part : quoteIdentifier(engine, part)))
    .join('.');

function target(engine: ServerEngine, object: PrivilegeGrant['object']): string {
  if (object.kind === 'object')
    return `${engine === 'postgres' ? 'TABLE ' : ''}${qualify(engine, object.ref)}`;
  if (object.kind === 'global') return engine === 'postgres' ? 'ALL TABLES IN SCHEMA public' : '*.*';
  if (object.pattern !== null) return patternSql(engine, object.pattern);
  const name = quoteIdentifier(engine, object.name ?? '');
  return engine === 'postgres' ? `${object.kind.toUpperCase()} ${name}` : `${name}.*`;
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
      const statements: string[] = [];
      if (op.patch.canLogin !== undefined)
        statements.push(
          pg
            ? `ALTER ROLE ${who} WITH ${op.patch.canLogin ? 'LOGIN' : 'NOLOGIN'}`
            : `ALTER USER ${who} ACCOUNT ${op.patch.canLogin ? 'UNLOCK' : 'LOCK'}`,
        );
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
      return op.grants.map(
        (grant) =>
          `${op.kind.toUpperCase()} ${grant.privilege} ON ${target(engine, grant.object)} ${op.kind === 'grant' ? 'TO' : 'FROM'} ${account(engine, grant.principal)}`,
      );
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
    case 'alterPrincipal':
      Object.assign(named(op), op.patch);
      return;
    case 'dropPrincipal':
      named(op);
      found.principals = found.principals.filter((p) => !same(p, op));
      found.grants = found.grants.filter((g) => !sameRef(g.principal, { name: op.name, host: op.host }));
      return;
    case 'grant':
      found.grants.push(...op.grants);
      return;
    case 'revoke':
      found.grants = found.grants.filter(
        (g) =>
          !op.grants.some(
            (r) =>
              sameRef(r.principal, g.principal) &&
              r.privilege === g.privilege &&
              JSON.stringify(r.object) === JSON.stringify(g.object),
          ),
      );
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
    case 'setConfig':
      named(op).attributes[`config.${op.parameter}`] = op.value;
      return;
  }
}

/** The grants `users.privileges` filters to. */
export function grantsFor(
  found: Accounts,
  principal: PrincipalRef | undefined,
  object: { name: string; schema: string | null } | undefined,
): PrivilegeGrant[] {
  return found.grants.filter(
    (grant) =>
      (principal === undefined || sameRef(grant.principal, principal)) &&
      (object === undefined ||
        (grant.object.kind === 'object' &&
          grant.object.ref.name === object.name &&
          grant.object.ref.schema === object.schema)),
  );
}
