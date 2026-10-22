import {
  CONFIG_PARAMETER_PATTERN,
  GRANT_OBJECT_PATTERN,
  PASSWORD_MASK,
  PRIVILEGE_PATTERN,
  suiteError,
  type PrincipalDraft,
  type PrincipalRef,
  type PrivilegeGrant,
  type SecurityCapabilities,
  type SecurityOperation,
} from '@suite/contracts';

import type { Dialect } from '../types';
import { withOp } from './ops';

// The FakeDriver's security DDL (WP 4.1): Postgres-flavoured role statements. Names, the parts of a dotted parameter
// and the parts of a grant pattern (except `*`) go through quoteIdentifier, values through literal; privileges are
// written as the keywords PRIVILEGE_PATTERN allows. `display` masks every password, and the `-- fake:` trailer never
// carries one. Roles have no host: a PrincipalRef's host is ignored. `{ name: 'public' }` is PUBLIC, a schema grant
// with the pattern `*` is every table (or, for USAGE, every sequence) in it, and revoking a grantable grant revokes its
// grant option alone (WP 5.11).

type Statement = { sql: string; display: string };
type Quoting = Pick<Dialect, 'quoteIdentifier' | 'literal' | 'qualify'>;

const MASK = PASSWORD_MASK;
const TABLE_PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];

/** What the fake can do with roles and grants (WP 5.11, K3): a small Postgres. */
export const FAKE_SECURITY_CAPABILITIES: SecurityCapabilities = {
  hosts: false,
  attributes: [
    { key: 'superuser', label: 'Superuser', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'createdb', label: 'Create databases', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'createrole', label: 'Create roles', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'replication', label: 'Replication', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'bypassrls', label: 'Bypass row security', kind: 'boolean', principals: ['role', 'user'] },
    { key: 'inherit', label: 'Inherit privileges', kind: 'boolean', principals: ['role', 'user'] },
    {
      key: 'connectionLimit',
      label: 'Connection limit',
      kind: 'integer',
      principals: ['user'],
      min: -1,
      unlimited: -1,
    },
  ],
  membership: { admin: true, inherit: true, set: true },
  config: true,
  dropOwned: true,
  privileges: [
    { on: 'database', privileges: ['CONNECT', 'CREATE', 'TEMPORARY'] },
    { on: 'schema', privileges: ['USAGE', 'CREATE'] },
    { on: 'schemaObjects', privileges: [...TABLE_PRIVILEGES, 'USAGE'] },
    { on: 'table', privileges: TABLE_PRIVILEGES },
    { on: 'view', privileges: TABLE_PRIVILEGES },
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
/** Role attributes the fake writes as keywords (`SUPERUSER` / `NOSUPERUSER`). */
const ATTRIBUTE_KEYWORDS = new Map([
  ['superuser', 'SUPERUSER'],
  ['createdb', 'CREATEDB'],
  ['createrole', 'CREATEROLE'],
  ['replication', 'REPLICATION'],
  ['bypassrls', 'BYPASSRLS'],
  ['inherit', 'INHERIT'],
]);

/** The operation with its passwords replaced, for the trailer: the fake only records that one was set. */
function masked(op: SecurityOperation): SecurityOperation {
  if (op.kind === 'setPassword') return { ...op, password: '' };
  if (op.kind === 'createPrincipal' && op.principal.password !== undefined)
    return { ...op, principal: { ...op.principal, password: '' } };
  return op;
}

export function createFakeSecurity(dialect: Quoting): NonNullable<Dialect['security']> {
  const q = (name: string): string => dialect.quoteIdentifier(name);
  const role = (ref: PrincipalRef): string => (ref.name === 'public' ? 'PUBLIC' : q(ref.name));
  /** Checks text the dialect writes unquoted against its contract pattern, in case a caller skipped the schema. */
  const checked = (value: string, pattern: RegExp, what: string): string => {
    if (!pattern.test(value)) throw suiteError('INVALID_INPUT', `That isn't a valid ${what}`);
    return value;
  };
  /** A dotted name, each part quoted: `"pg_stat_statements"."track"`. */
  const dotted = (name: string, pattern: RegExp, what: string, keepStar: boolean): string =>
    checked(name, pattern, what)
      .split('.')
      .map((part) => (keepStar && part === '*' ? part : q(part)))
      .join('.');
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
    checked(grant.privilege, PRIVILEGE_PATTERN, 'privilege: one or more upper-case words, such as SELECT');
    const { object } = grant;
    switch (object.kind) {
      case 'object':
        return `TABLE ${dialect.qualify(object.ref)}`;
      case 'database':
      case 'schema':
        if (object.kind === 'schema' && object.name !== null && object.pattern === '*')
          return `ALL ${grant.privilege === 'USAGE' ? 'SEQUENCES' : 'TABLES'} IN SCHEMA ${q(object.name)}`;
        if (object.pattern !== null)
          return `${object.kind.toUpperCase()} ${dotted(object.pattern, GRANT_OBJECT_PATTERN, 'grant pattern', true)}`;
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
        // A password is set at creation or with setPassword only; whatever a caller slips in here is dropped.
        const { name: rename, ...rest } = op.patch as Partial<PrincipalDraft>;
        delete rest.password;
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
                ? `GRANT ${on} TO ${role(grant.principal)}${grant.grantable ? ' WITH GRANT OPTION' : ''}`
                : `REVOKE ${grant.grantable ? 'GRANT OPTION FOR ' : ''}${on} FROM ${role(grant.principal)}`;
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
        const sql = `GRANT ${role(op.role)} TO ${role(op.member)}${flags.length > 0 ? ` WITH ${flags.join(', ')}` : ''}`;
        return { statements: [same(sql, 'GRANT ROLE')], warnings };
      }
      case 'revokeRole':
        return {
          statements: [same(`REVOKE ${role(op.role)} FROM ${role(op.member)}`, 'REVOKE ROLE')],
          warnings,
        };
      case 'setPassword': {
        if (op.host) warnings.push('Roles have no host; it is ignored.');
        const head = `ALTER ROLE ${q(op.name)} WITH PASSWORD `;
        return {
          statements: [statement(head + dialect.literal(op.password), head + MASK, op, 'ALTER ROLE')],
          warnings,
        };
      }
      case 'setConfig': {
        const parameter = dotted(op.parameter, CONFIG_PARAMETER_PATTERN, 'configuration parameter', false);
        const sql =
          op.value === null
            ? `ALTER ROLE ${q(op.name)} RESET ${parameter}`
            : `ALTER ROLE ${q(op.name)} SET ${parameter} = ${dialect.literal(op.value)}`;
        return { statements: [same(sql, 'ALTER ROLE')], warnings };
      }
    }
  };
}
