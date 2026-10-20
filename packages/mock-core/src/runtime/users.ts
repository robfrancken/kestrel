import { suiteError, type DbPrincipal, type PrivilegeGrant, type SecurityOperation } from '@suite/contracts';

import { fixtureGrants, fixturePrincipals, type ServerEngine } from '../fixtures/admin';
import { quoteIdentifier } from '../fixtures/engines';
import { qualify } from './sql';
import type { MockState } from './state';

// users.* (WP 4.1 for WP 5.11): accounts and grants per connection, changed by users.apply. The mock builds only the
// display text of each statement, with passwords masked, and never the SQL that would carry them.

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

const text = (value: string): string => `'${value.replaceAll("'", "''")}'`;

/** A principal as the engine writes it: `"name"` on Postgres, `'name'@'host'` on MySQL and MariaDB. */
function account(engine: ServerEngine, name: string, host?: string | null): string {
  return engine === 'postgres' ? quoteIdentifier(engine, name) : `${text(name)}@${text(host ?? '%')}`;
}

function target(engine: ServerEngine, object: PrivilegeGrant['object']): string {
  if (object.kind === 'object')
    return `${engine === 'postgres' ? 'TABLE ' : ''}${qualify(engine, object.ref)}`;
  if (object.kind === 'global') return engine === 'postgres' ? 'ALL TABLES IN SCHEMA public' : '*.*';
  const name = object.pattern ?? object.name ?? '';
  if (engine === 'postgres') return `${object.kind.toUpperCase()} ${quoteIdentifier(engine, name)}`;
  return `${object.pattern === null ? quoteIdentifier(engine, name) : `\`${name}\``}.*`;
}

/** The display text of the statements an operation runs. */
export function securityDisplay(engine: ServerEngine, op: SecurityOperation): string[] {
  const pg = engine === 'postgres';
  switch (op.kind) {
    case 'createPrincipal': {
      const { name, host, canLogin, password } = op.principal;
      const who = account(engine, name, host);
      if (!pg) return [`CREATE USER ${who}${password === undefined ? '' : ` IDENTIFIED BY ${MASK}`}`];
      return [
        `CREATE ROLE ${who} WITH ${canLogin ? 'LOGIN' : 'NOLOGIN'}${password === undefined ? '' : ` PASSWORD ${MASK}`}`,
      ];
    }
    case 'alterPrincipal': {
      const who = account(engine, op.name, op.host);
      const statements: string[] = [];
      if (op.patch.canLogin !== undefined)
        statements.push(
          pg
            ? `ALTER ROLE ${who} WITH ${op.patch.canLogin ? 'LOGIN' : 'NOLOGIN'}`
            : `ALTER USER ${who} ACCOUNT ${op.patch.canLogin ? 'UNLOCK' : 'LOCK'}`,
        );
      if (op.patch.password !== undefined)
        statements.push(
          pg ? `ALTER ROLE ${who} WITH PASSWORD ${MASK}` : `ALTER USER ${who} IDENTIFIED BY ${MASK}`,
        );
      if (op.patch.name !== undefined && op.patch.name !== op.name)
        statements.push(
          pg
            ? `ALTER ROLE ${who} RENAME TO ${quoteIdentifier(engine, op.patch.name)}`
            : `RENAME USER ${who} TO ${account(engine, op.patch.name, op.host)}`,
        );
      return statements;
    }
    case 'dropPrincipal': {
      const who = account(engine, op.name, op.host);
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
      const who = account(engine, op.name, op.host);
      return [pg ? `ALTER ROLE ${who} WITH PASSWORD ${MASK}` : `ALTER USER ${who} IDENTIFIED BY ${MASK}`];
    }
    case 'setConfig': {
      if (!pg) throw suiteError('UNSUPPORTED', 'MySQL accounts have no per-account settings.');
      const who = account(engine, op.name);
      return [
        op.value === null
          ? `ALTER ROLE ${who} RESET ${op.parameter}`
          : `ALTER ROLE ${who} SET ${op.parameter} = ${text(op.value)}`,
      ];
    }
  }
}

const same = (principal: DbPrincipal, name: string, host?: string | null): boolean =>
  principal.name === name && (host === undefined || host === null || principal.host === host);

/** Applies an operation to the mock's accounts, as the server would. */
export function applySecurity(found: Accounts, op: SecurityOperation): void {
  const named = (name: string, host?: string | null): DbPrincipal => {
    const principal = found.principals.find((p) => same(p, name, host));
    if (!principal) throw suiteError('QUERY_ERROR', `Role "${name}" does not exist`);
    return principal;
  };
  switch (op.kind) {
    case 'createPrincipal': {
      const { name, host, kind, canLogin, attributes } = op.principal;
      if (found.principals.some((p) => same(p, name, host)))
        throw suiteError('QUERY_ERROR', `Role "${name}" already exists`);
      found.principals.push({
        name,
        host: host ?? null,
        kind,
        canLogin,
        attributes,
        memberOf: [],
        passwordExpiresAt: null,
        locked: null,
      });
      return;
    }
    case 'alterPrincipal': {
      const principal = named(op.name, op.host);
      // The mock keeps no passwords.
      const patch = { ...op.patch };
      delete patch.password;
      Object.assign(principal, patch);
      return;
    }
    case 'dropPrincipal':
      named(op.name, op.host);
      found.principals = found.principals.filter((p) => !same(p, op.name, op.host));
      found.grants = found.grants.filter((g) => g.principal !== op.name);
      return;
    case 'grant':
      found.grants.push(...op.grants);
      return;
    case 'revoke':
      found.grants = found.grants.filter(
        (g) =>
          !op.grants.some(
            (r) =>
              r.principal === g.principal &&
              r.privilege === g.privilege &&
              JSON.stringify(r.object) === JSON.stringify(g.object),
          ),
      );
      return;
    case 'grantRole':
    case 'revokeRole': {
      named(op.role);
      const member = named(op.member);
      member.memberOf = member.memberOf.filter((m) => m.role !== op.role);
      if (op.kind === 'grantRole')
        member.memberOf.push({
          role: op.role,
          admin: op.admin ?? false,
          inherit: op.inherit ?? true,
          set: op.set ?? true,
        });
      return;
    }
    case 'setPassword':
      named(op.name, op.host);
      return;
    case 'setConfig':
      named(op.name).attributes[`config.${op.parameter}`] = op.value;
      return;
  }
}
