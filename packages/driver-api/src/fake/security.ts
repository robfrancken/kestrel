import {
  suiteError,
  type PrincipalDraft,
  type PrivilegeGrant,
  type SecurityOperation,
} from '@suite/contracts';

import type { Dialect } from '../types';
import { withOp } from './ops';

// The FakeDriver's security DDL (WP 4.1): Postgres-flavoured role statements. Names go through quoteIdentifier and
// values through literal; `display` masks every password, and the `-- fake:` trailer never carries one.

type Statement = { sql: string; display: string };
type Quoting = Pick<Dialect, 'quoteIdentifier' | 'literal' | 'qualify'>;

const MASK = "'********'";
/** Role attributes the fake writes as keywords (`SUPERUSER` / `NOSUPERUSER`). */
const ATTRIBUTE_KEYWORDS = new Map([
  ['superuser', 'SUPERUSER'],
  ['createdb', 'CREATEDB'],
  ['createrole', 'CREATEROLE'],
  ['replication', 'REPLICATION'],
  ['bypassrls', 'BYPASSRLS'],
  ['inherit', 'INHERIT'],
]);
/** A privilege is a keyword, never quoted, so only these shapes are written: `SELECT`, `ALL PRIVILEGES`. */
const PRIVILEGE = /^[A-Z]+(?: [A-Z]+)*$/;

/** The operation with its passwords replaced, for the trailer: the fake only records that one was set. */
function masked(op: SecurityOperation): SecurityOperation {
  if (op.kind === 'setPassword') return { ...op, password: '' };
  if (op.kind === 'createPrincipal' && op.principal.password !== undefined)
    return { ...op, principal: { ...op.principal, password: '' } };
  if (op.kind === 'alterPrincipal' && op.patch.password !== undefined)
    return { ...op, patch: { ...op.patch, password: '' } };
  return op;
}

export function createFakeSecurity(dialect: Quoting): NonNullable<Dialect['security']> {
  const q = (name: string): string => dialect.quoteIdentifier(name);
  const statement = (
    sql: string,
    display: string,
    operation: SecurityOperation | null,
    command: string,
  ): Statement => ({
    sql: withOp(sql, { op: 'security', operation: operation && masked(operation), command }),
    display,
  });

  /** `WITH LOGIN SUPERUSER … PASSWORD '…'`, and the warnings for what the fake doesn't write. */
  function options(draft: Partial<PrincipalDraft>, warnings: string[]): { sql: string; display: string } {
    const parts: string[] = [];
    if (draft.canLogin !== undefined) parts.push(draft.canLogin ? 'LOGIN' : 'NOLOGIN');
    for (const [key, value] of Object.entries(draft.attributes ?? {})) {
      const keyword = ATTRIBUTE_KEYWORDS.get(key);
      if (keyword && typeof value === 'boolean') parts.push(value ? keyword : `NO${keyword}`);
      else if (key === 'connectionLimit' && typeof value === 'number' && Number.isInteger(value))
        parts.push(`CONNECTION LIMIT ${value}`);
      else warnings.push(`The attribute "${key}" isn't written.`);
    }
    if (draft.host) warnings.push('Roles have no host; it is ignored.');
    const sql = parts.length > 0 ? ` WITH ${parts.join(' ')}` : '';
    if (draft.password === undefined) return { sql, display: sql };
    const prefix = parts.length > 0 ? `${sql} ` : ' WITH ';
    return {
      sql: `${prefix}PASSWORD ${dialect.literal(draft.password)}`,
      display: `${prefix}PASSWORD ${MASK}`,
    };
  }

  function target(grant: PrivilegeGrant): string {
    if (!PRIVILEGE.test(grant.privilege))
      throw suiteError('INVALID_INPUT', 'A privilege is one or more upper-case words, such as SELECT');
    const { object } = grant;
    switch (object.kind) {
      case 'object':
        return `TABLE ${dialect.qualify(object.ref)}`;
      case 'database':
      case 'schema':
        if (object.name === null) throw suiteError('INVALID_INPUT', `A ${object.kind} grant needs a name`);
        return `${object.kind.toUpperCase()} ${q(object.name)}`;
      case 'global':
        throw suiteError('UNSUPPORTED', 'FakeDriver grants on a database, a schema or an object only');
    }
  }

  return (op) => {
    const warnings: string[] = [];
    const same = (sql: string, command: string): Statement => statement(sql, sql, op, command);
    switch (op.kind) {
      case 'createPrincipal': {
        const { sql, display } = options(op.principal, warnings);
        const head = `CREATE ROLE ${q(op.principal.name)}`;
        return { statements: [statement(head + sql, head + display, op, 'CREATE ROLE')], warnings };
      }
      case 'alterPrincipal': {
        const statements: Statement[] = [];
        const { name: rename, ...rest } = op.patch;
        let name = op.name;
        if (rename !== undefined && rename !== name) {
          statements.push(
            statement(
              `ALTER ROLE ${q(name)} RENAME TO ${q(rename)}`,
              `ALTER ROLE ${q(name)} RENAME TO ${q(rename)}`,
              { kind: 'alterPrincipal', name, patch: { name: rename } },
              'ALTER ROLE',
            ),
          );
          name = rename;
        }
        const { sql, display } = options(rest, warnings);
        if (rest.kind !== undefined) warnings.push("A role's kind isn't changed.");
        if (sql !== '')
          statements.push(
            statement(
              `ALTER ROLE ${q(name)}${sql}`,
              `ALTER ROLE ${q(name)}${display}`,
              { kind: 'alterPrincipal', name, patch: rest },
              'ALTER ROLE',
            ),
          );
        if (statements.length === 0) warnings.push('Nothing to change.');
        return { statements, warnings };
      }
      case 'dropPrincipal': {
        const statements: Statement[] = [];
        if (op.reassignTo !== undefined) {
          const sql = `REASSIGN OWNED BY ${q(op.name)} TO ${q(op.reassignTo)}`;
          statements.push(statement(sql, sql, null, 'REASSIGN OWNED'));
        }
        if (op.dropOwned) {
          const sql = `DROP OWNED BY ${q(op.name)}`;
          statements.push(statement(sql, sql, null, 'DROP OWNED'));
        }
        statements.push(same(`DROP ROLE ${q(op.name)}`, 'DROP ROLE'));
        return { statements, warnings };
      }
      case 'grant':
      case 'revoke':
        return {
          statements: op.grants.map((grant) => {
            const on = `${grant.privilege} ON ${target(grant)}`;
            const sql =
              op.kind === 'grant'
                ? `GRANT ${on} TO ${q(grant.principal)}${grant.grantable ? ' WITH GRANT OPTION' : ''}`
                : `REVOKE ${on} FROM ${q(grant.principal)}`;
            return statement(sql, sql, { kind: op.kind, grants: [grant] }, op.kind.toUpperCase());
          }),
          warnings,
        };
      case 'grantRole': {
        const flags = [
          op.admin === undefined ? null : `ADMIN ${op.admin ? 'TRUE' : 'FALSE'}`,
          op.inherit === undefined ? null : `INHERIT ${op.inherit ? 'TRUE' : 'FALSE'}`,
          op.set === undefined ? null : `SET ${op.set ? 'TRUE' : 'FALSE'}`,
        ].filter((flag) => flag !== null);
        const sql = `GRANT ${q(op.role)} TO ${q(op.member)}${flags.length > 0 ? ` WITH ${flags.join(', ')}` : ''}`;
        return { statements: [same(sql, 'GRANT ROLE')], warnings };
      }
      case 'revokeRole':
        return { statements: [same(`REVOKE ${q(op.role)} FROM ${q(op.member)}`, 'REVOKE ROLE')], warnings };
      case 'setPassword': {
        if (op.host) warnings.push('Roles have no host; it is ignored.');
        const head = `ALTER ROLE ${q(op.name)} WITH PASSWORD `;
        return {
          statements: [statement(head + dialect.literal(op.password), head + MASK, op, 'ALTER ROLE')],
          warnings,
        };
      }
      case 'setConfig': {
        const sql =
          op.value === null
            ? `ALTER ROLE ${q(op.name)} RESET ${q(op.parameter)}`
            : `ALTER ROLE ${q(op.name)} SET ${q(op.parameter)} = ${dialect.literal(op.value)}`;
        return { statements: [same(sql, 'ALTER ROLE')], warnings };
      }
    }
  };
}
