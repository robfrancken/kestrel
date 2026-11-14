import {
  CONFIG_PARAMETER_PATTERN,
  PASSWORD_MASK,
  PRIVILEGE_PATTERN,
  suiteError,
  type ObjectRef,
  type PrincipalDraft,
  type PrincipalRef,
  type PrivilegeGrant,
  type PrivilegeLevel,
  type SecurityOperation,
} from '@suite/contracts';

import { quoteIdentifier } from '../dialect/quote';
import { securityCapabilitiesPostgres } from './capabilities';
import { SCRAM_ITERATIONS, scramSalt, scramVerifier, sendsVerifier } from './scram';

// Dialect.security on Postgres (WP 5.11 plan §2.2 and §2.6): the statements of one security operation. Every name is
// quoted and at most 63 bytes (the server would truncate a longer one, so two names could become one); values go
// through the session's literal(); privileges are keywords the version lists for the target (capabilities.ts). A
// password goes as the SCRAM verifier this driver computes (scram.ts), or, when SASLprep could change it, as text for
// the server to hash, with a warning; `display` shows it as PASSWORD_MASK either way. `{ name: 'public' }` is PUBLIC
// in a grant. A revoke of a grantable grant, or a revokeRole that names an option, takes that option alone.

export interface SecurityContext {
  /** A string literal as the session reads it (standard_conforming_strings). */
  literal: (text: string) => string;
  versionNumber: number | null;
  /** The verifier's salt; random unless a test pins it. */
  salt?: () => Buffer;
  /** The server's `scram_iterations` (Postgres 16 and later); null or absent when unknown. */
  iterations?: number | null;
}

type Statement = { sql: string; display: string };
type Built = { statements: Statement[]; warnings: string[] };

const NAME_MAX_BYTES = 63;
/** `rolconnlimit` is an int4. */
const INT4_MAX = 2_147_483_647;
const OPTIONS_SINCE = 160000;

const BOOLEAN_ATTRIBUTES = [
  ['superuser', 'SUPERUSER'],
  ['createdb', 'CREATEDB'],
  ['createrole', 'CREATEROLE'],
  ['inherit', 'INHERIT'],
  ['replication', 'REPLICATION'],
  ['ignoresRowSecurity', 'BYPASSRLS'],
] as const;
const KNOWN_ATTRIBUTES = new Set<string>([
  ...BOOLEAN_ATTRIBUTES.map(([key]) => key),
  'connectionLimit',
  'validUntil',
]);

/** A date, or a date and time, as Postgres reads a timestamptz literal. */
const TIMESTAMP =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

/** Settings whose value is a list the server quotes element by element (GUC_LIST_QUOTE). */
const LIST_SETTINGS = new Set([
  'search_path',
  'temp_tablespaces',
  'session_preload_libraries',
  'local_preload_libraries',
  'shared_preload_libraries',
]);

const invalid = (message: string) => suiteError('INVALID_INPUT', message);
const same = (sql: string): Statement => ({ sql, display: sql });

function ident(name: string): string {
  if (Buffer.byteLength(name, 'utf8') > NAME_MAX_BYTES)
    throw invalid(`"${name}" is longer than the 63 bytes Postgres allows in a name.`);
  return quoteIdentifier(name);
}

const qualified = (ref: Pick<ObjectRef, 'schema' | 'name'>): string =>
  ref.schema === null ? ident(ref.name) : `${ident(ref.schema)}.${ident(ref.name)}`;

/** A privilege's grantee: PUBLIC for `{ name: 'public' }`, which no role can be called. */
const grantee = (ref: PrincipalRef): string => (ref.name === 'public' ? 'PUBLIC' : ident(ref.name));

/** A dotted configuration parameter, each part quoted: `"pg_stat_statements"."track"`. */
function parameterSql(parameter: string): string {
  if (!CONFIG_PARAMETER_PATTERN.test(parameter))
    throw invalid(`"${parameter}" isn't a configuration parameter.`);
  return parameter.split('.').map(ident).join('.');
}

/** The elements of a list setting as the server lists it back: `app, "$user"` → `app`, `$user`. */
function listElements(value: string): string[] {
  const elements: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < value.length; i++) {
    const char = value[i] ?? '';
    if (char === '"') {
      if (quoted && value[i + 1] === '"') {
        current += '"';
        i++;
      } else quoted = !quoted;
    } else if (char === ',' && !quoted) {
      elements.push(current.trim());
      current = '';
    } else current += char;
  }
  elements.push(current.trim());
  return elements;
}

export function securityPostgres(op: SecurityOperation, ctx: SecurityContext): Built {
  const warnings: string[] = [];
  const capabilities = securityCapabilitiesPostgres(ctx.versionNumber);
  const options = (ctx.versionNumber ?? 0) >= OPTIONS_SINCE;
  const literal = (text: string): string => ctx.literal(text);
  const noHost = (host: string | null | undefined): void => {
    if (host) warnings.push('Postgres roles have no host; it is ignored.');
  };

  /** `LOGIN CREATEDB CONNECTION LIMIT 5 …` for the fields a draft sets. */
  function attributeSql(draft: Partial<PrincipalDraft>): string[] {
    const parts: string[] = [];
    if (draft.canLogin !== undefined) parts.push(draft.canLogin ? 'LOGIN' : 'NOLOGIN');
    const attributes = draft.attributes ?? {};
    for (const [key, keyword] of BOOLEAN_ATTRIBUTES) {
      if (!(key in attributes)) continue;
      const value = attributes[key];
      if (typeof value !== 'boolean') throw invalid(`The attribute "${key}" is true or false.`);
      parts.push(value ? keyword : `NO${keyword}`);
    }
    if ('connectionLimit' in attributes) {
      const value = attributes['connectionLimit'];
      if (typeof value !== 'number' || !Number.isInteger(value) || value < -1 || value > INT4_MAX)
        throw invalid('A connection limit is a whole number up to 2147483647, or -1 for none.');
      parts.push(`CONNECTION LIMIT ${value}`);
    }
    if ('validUntil' in attributes) {
      const value = attributes['validUntil'];
      if (value !== null && (typeof value !== 'string' || !TIMESTAMP.test(value)))
        throw invalid('"Valid until" is a date and time, or empty for no limit.');
      parts.push(`VALID UNTIL ${literal(value ?? 'infinity')}`);
    }
    for (const key of Object.keys(attributes))
      if (!KNOWN_ATTRIBUTES.has(key)) warnings.push(`The attribute "${key}" isn't written.`);
    return parts;
  }

  /** `PASSWORD '<verifier>'`, shown as `PASSWORD <password>`. */
  function passwordSql(password: string): Statement {
    if (password === '') {
      warnings.push('An empty password removes the role’s password, so it can’t sign in with one.');
      return same('PASSWORD NULL');
    }
    const display = `PASSWORD ${PASSWORD_MASK}`;
    // The server's own count when it asks for more work than the default, never less (review of #227).
    const iterations = Math.max(ctx.iterations ?? SCRAM_ITERATIONS, SCRAM_ITERATIONS);
    if (sendsVerifier(password))
      return {
        sql: `PASSWORD ${literal(scramVerifier(password, (ctx.salt ?? scramSalt)(), iterations))}`,
        display,
      };
    warnings.push(
      'This password has characters outside ASCII, so it goes to the server as text for the server to hash. A ' +
        'server that logs statements can log it.',
    );
    return { sql: `PASSWORD ${literal(password)}`, display };
  }

  /** The level and the words of a grant's target, after checking the privilege is one the level lists. */
  function target(grant: PrivilegeGrant): { level: PrivilegeLevel; on: string } {
    const { object, privilege } = grant;
    let level: PrivilegeLevel;
    let on: string;
    switch (object.kind) {
      case 'global':
        throw invalid(
          'Postgres has no server-wide privileges: use the role’s attributes, such as SUPERUSER.',
        );
      case 'database':
        if (object.pattern !== null || object.name === null)
          throw invalid('On Postgres, grant on a database by its name.');
        [level, on] = ['database', `DATABASE ${ident(object.name)}`];
        break;
      case 'schema':
        if (object.name === null) throw invalid('A schema grant needs the schema’s name.');
        if (object.pattern === null) [level, on] = ['schema', `SCHEMA ${ident(object.name)}`];
        else if (object.pattern === '*')
          [level, on] = [
            'schemaObjects',
            `ALL ${privilege === 'USAGE' ? 'SEQUENCES' : 'TABLES'} IN SCHEMA ${ident(object.name)}`,
          ];
        else throw invalid('On Postgres, a schema grant’s pattern is * (every object in it) or none.');
        break;
      case 'object': {
        const { ref } = object;
        if (ref.kind === 'table' || ref.kind === 'partition' || ref.kind === 'foreignTable')
          [level, on] = ['table', `TABLE ${qualified(ref)}`];
        else if (ref.kind === 'view' || ref.kind === 'materializedView')
          [level, on] = ['view', `TABLE ${qualified(ref)}`];
        else if (ref.kind === 'sequence') [level, on] = ['sequence', `SEQUENCE ${qualified(ref)}`];
        else throw invalid(`Privileges on a ${ref.kind} aren’t managed here.`);
        break;
      }
    }
    const allowed = capabilities.privileges.find((entry) => entry.on === level)?.privileges ?? [];
    if (!PRIVILEGE_PATTERN.test(privilege) || !allowed.includes(privilege))
      throw invalid(
        `${privilege} can’t be granted on this ${level === 'schemaObjects' ? 'schema’s objects' : level}.`,
      );
    return { level, on };
  }

  /** One statement per principal, target and grant option, listing their privileges. */
  function grants(kind: 'grant' | 'revoke', list: PrivilegeGrant[]): Statement[] {
    const groups = new Map<string, { on: string; to: string; grantable: boolean; privileges: string[] }>();
    for (const grant of list) {
      const { on } = target(grant);
      const to = grantee(grant.principal);
      if (kind === 'grant' && grant.grantable && to === 'PUBLIC')
        throw invalid('PUBLIC can’t be given the grant option.');
      noHost(grant.principal.host);
      const key = JSON.stringify([on, to, grant.grantable]);
      const group = groups.get(key) ?? { on, to, grantable: grant.grantable, privileges: [] };
      if (!group.privileges.includes(grant.privilege)) group.privileges.push(grant.privilege);
      groups.set(key, group);
    }
    return [...groups.values()].map(({ on, to, grantable, privileges }) =>
      same(
        kind === 'grant'
          ? `GRANT ${privileges.join(', ')} ON ${on} TO ${to}${grantable ? ' WITH GRANT OPTION' : ''}`
          : `REVOKE ${grantable ? 'GRANT OPTION FOR ' : ''}${privileges.join(', ')} ON ${on} FROM ${to}`,
      ),
    );
  }

  const statements: Statement[] = [];
  switch (op.kind) {
    case 'createPrincipal': {
      const { principal } = op;
      noHost(principal.host);
      const parts = attributeSql(principal);
      const password = principal.password === undefined ? null : passwordSql(principal.password);
      const head = `CREATE ROLE ${ident(principal.name)}`;
      const sql = [...parts, ...(password ? [password.sql] : [])];
      const display = [...parts, ...(password ? [password.display] : [])];
      statements.push({
        sql: sql.length === 0 ? head : `${head} WITH ${sql.join(' ')}`,
        display: display.length === 0 ? head : `${head} WITH ${display.join(' ')}`,
      });
      break;
    }
    case 'alterPrincipal': {
      noHost(op.host);
      // A password is set at creation or with setPassword only: whatever a caller slips in here is dropped.
      const { name: rename, kind, host, ...rest } = op.patch as Partial<PrincipalDraft>;
      delete rest.password;
      noHost(host);
      if (kind !== undefined)
        warnings.push('A role’s kind follows its LOGIN attribute; it isn’t changed on its own.');
      let name = op.name;
      if (rename !== undefined && rename !== name) {
        statements.push(same(`ALTER ROLE ${ident(name)} RENAME TO ${ident(rename)}`));
        warnings.push(
          'Renaming a role clears its password if the password is MD5-hashed; a SCRAM password is kept.',
        );
        name = rename;
      }
      const parts = attributeSql(rest);
      if (parts.length > 0) statements.push(same(`ALTER ROLE ${ident(name)} WITH ${parts.join(' ')}`));
      if (statements.length === 0) warnings.push('Nothing to change.');
      break;
    }
    case 'dropPrincipal': {
      noHost(op.host);
      const name = ident(op.name);
      if (op.reassignTo !== undefined)
        statements.push(same(`REASSIGN OWNED BY ${name} TO ${ident(op.reassignTo)}`));
      if (op.dropOwned) {
        statements.push(same(`DROP OWNED BY ${name}`));
        warnings.push(
          'DROP OWNED drops the objects the role owns, with their data, and revokes its privileges.',
        );
      }
      statements.push(same(`DROP ROLE ${name}`));
      warnings.push(
        op.reassignTo !== undefined || op.dropOwned
          ? 'REASSIGN OWNED and DROP OWNED act on the current database only: what the role owns or holds in other ' +
              'databases still stops DROP ROLE.'
          : 'Objects the role owns, or privileges it holds, in any database stop DROP ROLE.',
      );
      break;
    }
    case 'grant':
    case 'revoke':
      statements.push(...grants(op.kind, op.grants));
      break;
    case 'grantRole': {
      noHost(op.role.host);
      noHost(op.member.host);
      if (!options && (op.inherit !== undefined || op.set !== undefined))
        throw invalid('The INHERIT and SET options of a membership need Postgres 16 or later.');
      const head = `GRANT ${ident(op.role.name)} TO ${ident(op.member.name)}`;
      const flags = options
        ? [
            ['ADMIN', op.admin],
            ['INHERIT', op.inherit],
            ['SET', op.set],
          ]
            .filter(([, value]) => value !== undefined)
            .map(([option, value]) => `${String(option)} ${value ? 'TRUE' : 'FALSE'}`)
        : [];
      if (options) statements.push(same(flags.length === 0 ? head : `${head} WITH ${flags.join(', ')}`));
      else statements.push(same(op.admin ? `${head} WITH ADMIN OPTION` : head));
      break;
    }
    case 'revokeRole': {
      noHost(op.role.host);
      noHost(op.member.host);
      const named = (
        [
          ['ADMIN', op.admin],
          ['INHERIT', op.inherit],
          ['SET', op.set],
        ] as const
      )
        .filter(([, value]) => value === true)
        .map(([option]) => option);
      if (!options && named.some((option) => option !== 'ADMIN'))
        throw invalid('The INHERIT and SET options of a membership need Postgres 16 or later.');
      const tail = `${ident(op.role.name)} FROM ${ident(op.member.name)}`;
      if (named.length === 0) statements.push(same(`REVOKE ${tail}`));
      for (const option of named) statements.push(same(`REVOKE ${option} OPTION FOR ${tail}`));
      break;
    }
    case 'setPassword': {
      noHost(op.host);
      const head = `ALTER ROLE ${ident(op.name)} WITH `;
      const password = passwordSql(op.password);
      statements.push({ sql: head + password.sql, display: head + password.display });
      break;
    }
    case 'setConfig': {
      const role = ident(op.name);
      const parameter = parameterSql(op.parameter);
      if (op.value === null) statements.push(same(`ALTER ROLE ${role} RESET ${parameter}`));
      else {
        const values = LIST_SETTINGS.has(op.parameter.toLowerCase()) ? listElements(op.value) : [op.value];
        statements.push(same(`ALTER ROLE ${role} SET ${parameter} = ${values.map(literal).join(', ')}`));
      }
      break;
    }
  }
  return { statements, warnings: [...new Set(warnings)] };
}
