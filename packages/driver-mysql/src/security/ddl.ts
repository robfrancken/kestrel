import {
  PASSWORD_MASK,
  PRIVILEGE_PATTERN,
  suiteError,
  type PrincipalDraft,
  type PrivilegeGrant,
  type PrivilegeLevel,
  type SecurityOperation,
} from '@suite/contracts';

import { qualify, quoteIdentifier } from '../dialect/quote';
import type { Flavor } from '../flavor';
import { LIFETIME_MAX, LIMITS, pluginsOf, securityCapabilitiesMysql, SOCKET_PLUGINS } from './capabilities';
import { nativeHash } from './native-hash';

// Dialect.security on MySQL and MariaDB (WP 5.11 plan §2.2 and §2.6): the statements of one security operation. An
// account is `'name'@'host'`, both string literals for the session's sql_mode (`str`), the host `%` when none is
// given; on MariaDB an account with no host is a role, written `'name'`. Databases and tables are backtick-quoted. A
// database name's `_` and `%` are escaped while they are wildcards (partial_revokes off, and always on MariaDB), so a
// grant on `shop_db` never reaches `shopXdb`; a pattern keeps them, and is refused while they're literal. Privileges
// are keywords the server lists for the target (capabilities.ts). A password goes to MySQL as text (account statements
// take no placeholder; the server rewrites it out of its logs), and to MariaDB as the mysql_native_password hash
// (native-hash.ts), or as text for another plugin, with a warning; `display` shows it as PASSWORD_MASK either way.

export interface SecurityContext {
  flavor: Flavor;
  /** ServerInfo.versionNumber. */
  version: number | null;
  /** A string literal for the session's sql_mode. */
  str: (value: string) => string;
  /** @@partial_revokes as the session read it at connect (false before MySQL 8.0.16 and on MariaDB); null if unknown. */
  partialRevokes: boolean | null;
  /** Whether the session's sql_mode has NO_AUTO_CREATE_USER (MariaDB); null or absent when unknown. */
  noAutoCreateUser?: boolean | null;
}

type Statement = { sql: string; display: string };
type Built = { statements: Statement[]; warnings: string[] };

/** The longest names the servers allow, in characters. */
const NAME_MAX: Record<Flavor, number> = { mysql: 32, mariadb: 80 };
const MARIADB_ROLE_MAX = 128;
const HOST_MAX = 255;
const NATIVE = 'mysql_native_password';
/** A resource limit's largest value (an unsigned int). */
const LIMIT_MAX = 4_294_967_295;

const KNOWN_ATTRIBUTES = new Set<string>(['plugin', 'expiresAfterDays', ...LIMITS.map(([key]) => key)]);

const invalid = (message: string) => suiteError('INVALID_INPUT', message);
const same = (sql: string): Statement => ({ sql, display: sql });

/** `_`, `%` and the escape character itself escaped, so a database name in a grant matches only itself. */
const escapeWildcards = (name: string): string => name.replace(/[\\_%]/g, '\\$&');
/**
 * What a password can't hold: a literal writes these as escapes the core's redaction doesn't look for, so a syntax
 * error quoting the statement could show part of the password.
 */
// eslint-disable-next-line no-control-regex -- control characters are exactly what is refused
const PASSWORD_CONTROLS = /[\0\n\r\x1a]/;

export function securityMysql(op: SecurityOperation, ctx: SecurityContext): Built {
  const { flavor, str } = ctx;
  const mariadb = flavor === 'mariadb';
  const engine = mariadb ? 'MariaDB' : 'MySQL';
  const capabilities = securityCapabilitiesMysql(flavor, ctx.version);
  const wildcards = ctx.partialRevokes !== true;
  const warnings: string[] = [];

  function checked(text: string, max: number, what: string): string {
    if (text.includes('\0')) throw invalid(`A ${what} can’t hold a NUL character.`);
    if ([...text].length > max)
      throw invalid(`"${text}" is longer than the ${max} characters ${engine} allows in a ${what}.`);
    return text;
  }

  /** A MariaDB role: its name alone. */
  const role = (name: string): string => str(checked(name, MARIADB_ROLE_MAX, 'role name'));

  /** An account: `'name'@'host'`; on MariaDB, a role when there is no host. */
  function account(name: string, host: string | undefined): string {
    if (mariadb && host === undefined) return role(name);
    return `${str(checked(name, NAME_MAX[flavor], 'user name'))}@${str(checked(host ?? '%', HOST_MAX, 'host'))}`;
  }

  /** A role a grantRole or revokeRole names: an account on MySQL, a name on MariaDB. */
  function roleOf(ref: { name: string; host?: string }): string {
    if (!mariadb) return account(ref.name, ref.host);
    if (ref.host !== undefined) warnings.push('MariaDB roles have no host; it is ignored.');
    return role(ref.name);
  }

  function plugin(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string' || !pluginsOf(flavor, ctx.version).includes(value))
      throw invalid(
        `This ${engine} server doesn’t offer the authentication plugin "${typeof value === 'string' ? value : '?'}".`,
      );
    return value;
  }

  function integer(key: string, value: unknown, max: number): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > max)
      throw invalid(`"${key}" is a whole number from 0 to ${max}, where 0 means no limit.`);
    return value;
  }

  /** The `WITH …` limits, `ACCOUNT LOCK`/`UNLOCK` and `PASSWORD EXPIRE …` clauses a draft sets. */
  function options(draft: Partial<PrincipalDraft>, create: boolean): string[] {
    const attributes = draft.attributes ?? {};
    const parts: string[] = [];
    const limits = LIMITS.filter(([key]) => key in attributes).map(
      ([key, keyword]) => `${keyword} ${integer(key, attributes[key], LIMIT_MAX)}`,
    );
    if (limits.length > 0) parts.push(`WITH ${limits.join(' ')}`);
    if (draft.canLogin === false) parts.push('ACCOUNT LOCK');
    else if (draft.canLogin === true && !create) parts.push('ACCOUNT UNLOCK');
    if ('expiresAfterDays' in attributes) {
      const days = attributes['expiresAfterDays'];
      if (days === null) parts.push('PASSWORD EXPIRE DEFAULT');
      else if (integer('expiresAfterDays', days, LIFETIME_MAX) === 0) parts.push('PASSWORD EXPIRE NEVER');
      else parts.push(`PASSWORD EXPIRE INTERVAL ${days} DAY`);
    }
    for (const key of Object.keys(attributes))
      if (!KNOWN_ATTRIBUTES.has(key)) warnings.push(`The attribute "${key}" isn’t written.`);
    return parts;
  }

  /** `IDENTIFIED …` for a password (never empty), with the plugin when one is named. */
  function identified(password: string, using: string | null): Statement {
    if (password === '') throw invalid('Type a password: an empty one lets anyone sign in to the account.');
    if (PASSWORD_CONTROLS.test(password)) throw invalid('A password can’t hold a NUL, a line break or ^Z.');
    if (!mariadb) {
      const head = using === null ? 'IDENTIFIED BY' : `IDENTIFIED WITH ${using} BY`;
      return { sql: `${head} ${str(password)}`, display: `${head} ${PASSWORD_MASK}` };
    }
    if (using === null || using === NATIVE)
      return {
        sql: `IDENTIFIED BY PASSWORD ${str(nativeHash(password))}`,
        display: `IDENTIFIED BY PASSWORD ${PASSWORD_MASK}`,
      };
    warnings.push(
      `MariaDB hashes a password for ${using} itself, so it goes to the server as text. A server that logs ` +
        'statements can log it.',
    );
    return {
      sql: `IDENTIFIED VIA ${using} USING PASSWORD(${str(password)})`,
      display: `IDENTIFIED VIA ${using} USING PASSWORD(${PASSWORD_MASK})`,
    };
  }

  /** The level and the words of a grant's target. */
  function target(grant: PrivilegeGrant): { level: PrivilegeLevel; on: string } {
    const { object } = grant;
    let level: PrivilegeLevel;
    let on: string;
    switch (object.kind) {
      case 'global':
        [level, on] = ['global', '*.*'];
        break;
      case 'database':
      case 'schema':
        if (object.pattern !== null) {
          if (object.kind === 'schema' && object.pattern === '*')
            throw invalid(`${engine} has no schemas: grant on the database.`);
          if (!wildcards)
            throw invalid(
              'With partial_revokes on, MySQL reads % and _ in a grant literally: grant on each database by its name.',
            );
          const [database, rest] = object.pattern.split('.');
          if (!database || database === '*' || (rest !== undefined && rest !== '*'))
            throw invalid(
              'A database pattern names databases, such as shop\\_%: use a global grant for all of them.',
            );
          [level, on] = ['database', `${quoteIdentifier(database)}.*`];
        } else {
          if (object.name === null) throw invalid('A database grant needs the database’s name.');
          [level, on] = [
            'database',
            `${quoteIdentifier(wildcards ? escapeWildcards(object.name) : object.name)}.*`,
          ];
        }
        break;
      case 'object': {
        const { ref } = object;
        if (ref.kind === 'table' || ref.kind === 'partition' || ref.kind === 'sequence') level = 'table';
        else if (ref.kind === 'view') level = 'view';
        else throw invalid(`Privileges on a ${ref.kind} aren’t managed here.`);
        on = qualify(ref);
        break;
      }
    }
    const allowed = capabilities.privileges.find((entry) => entry.on === level)?.privileges ?? [];
    if (!PRIVILEGE_PATTERN.test(grant.privilege) || !allowed.includes(grant.privilege))
      throw invalid(`${grant.privilege} can’t be granted on this ${level === 'global' ? 'server' : level}.`);
    return { level, on };
  }

  /** One statement per account, target and grant option, listing their privileges. */
  function grants(kind: 'grant' | 'revoke', list: PrivilegeGrant[]): Statement[] {
    const groups = new Map<string, { on: string; to: string; grantable: boolean; privileges: string[] }>();
    for (const grant of list) {
      const { on } = target(grant);
      const to = account(grant.principal.name, grant.principal.host);
      const key = JSON.stringify([on, to, grant.grantable]);
      const group = groups.get(key) ?? { on, to, grantable: grant.grantable, privileges: [] };
      if (!group.privileges.includes(grant.privilege)) group.privileges.push(grant.privilege);
      groups.set(key, group);
    }
    return [...groups.values()].map(({ on, to, grantable, privileges }) => {
      if (kind === 'grant')
        return same(
          `GRANT ${privileges.join(', ')} ON ${on} TO ${to}${grantable ? ' WITH GRANT OPTION' : ''}`,
        );
      // The grant option belongs to the level, not to one privilege.
      if (grantable)
        warnings.push(
          'REVOKE GRANT OPTION takes the grant option away for every privilege the account holds at that level, ' +
            'not only the ones listed.',
        );
      return same(`REVOKE ${grantable ? 'GRANT OPTION' : privileges.join(', ')} ON ${on} FROM ${to}`);
    });
  }

  function noOptions(
    op: { inherit?: boolean; set?: boolean },
    given: (value: boolean | undefined) => boolean,
  ): void {
    if (given(op.inherit) || given(op.set)) throw invalid(`${engine} roles have no INHERIT or SET option.`);
  }

  const statements: Statement[] = [];
  switch (op.kind) {
    case 'createPrincipal': {
      const { principal } = op;
      if (principal.kind === 'role') {
        if (mariadb && principal.host) warnings.push('MariaDB roles have no host; it is ignored.');
        if (principal.password !== undefined) warnings.push('A role has no password; it isn’t set.');
        statements.push(
          same(
            `CREATE ROLE ${mariadb ? role(principal.name) : account(principal.name, principal.host ?? undefined)}`,
          ),
        );
        break;
      }
      const head = `CREATE USER ${account(principal.name, principal.host ?? '%')}`;
      const using = plugin(principal.attributes['plugin']);
      // A socket plugin signs in as the operating-system user of the same name, so it takes no password.
      const socket = using !== null && SOCKET_PLUGINS.includes(using);
      if (socket && principal.password)
        throw invalid(
          `${using} signs in as the operating-system user of the same name: it takes no password.`,
        );
      // Any other account with no password would let anyone sign in to it: it is created locked instead.
      const locked = !socket && !principal.password;
      if (locked && principal.canLogin)
        warnings.push(
          'This account has no password, so it is created locked: set a password, then unlock it.',
        );
      const auth: Statement | null = principal.password
        ? identified(principal.password, using)
        : using === null
          ? null
          : same(`IDENTIFIED ${mariadb ? 'VIA' : 'WITH'} ${using}`);
      const rest = options(locked ? { ...principal, canLogin: false } : principal, true);
      const join = (part: 'sql' | 'display') => [head, ...(auth ? [auth[part]] : []), ...rest].join(' ');
      statements.push({ sql: join('sql'), display: join('display') });
      break;
    }
    case 'alterPrincipal': {
      // A password is set at creation or with setPassword only: whatever a caller slips in here is dropped.
      const { name: rename, host: rehost, kind, ...rest } = op.patch as Partial<PrincipalDraft>;
      delete rest.password;
      if (rest.attributes && 'plugin' in rest.attributes)
        throw invalid('The authentication plugin is chosen when the account is created.');
      if (kind !== undefined) warnings.push('An account’s kind isn’t changed on its own.');
      let current = account(op.name, op.host);
      const newName = rename ?? op.name;
      const newHost = rehost === null ? '%' : (rehost ?? op.host);
      if (newName !== op.name || newHost !== op.host) {
        if (mariadb && op.host === undefined) throw invalid('MariaDB can’t rename a role.');
        const renamed = account(newName, newHost);
        statements.push(same(`RENAME USER ${current} TO ${renamed}`));
        current = renamed;
      }
      const parts = options(rest, false);
      if (parts.length > 0) statements.push(same(`ALTER USER ${current} ${parts.join(' ')}`));
      if (statements.length === 0) warnings.push('Nothing to change.');
      break;
    }
    case 'dropPrincipal':
      if (op.reassignTo !== undefined || op.dropOwned)
        throw invalid(
          `${engine} has no REASSIGN OWNED or DROP OWNED: what an account defined keeps its definer.`,
        );
      statements.push(
        same(
          mariadb && op.host === undefined
            ? `DROP ROLE ${role(op.name)}`
            : `DROP USER ${account(op.name, op.host)}`,
        ),
      );
      break;
    case 'grant':
    case 'revoke':
      statements.push(...grants(op.kind, op.grants));
      if (op.kind === 'grant' && mariadb && ctx.noAutoCreateUser !== true)
        warnings.push(
          'MariaDB creates an account a grant names when it doesn’t exist, with no password, unless sql_mode has ' +
            'NO_AUTO_CREATE_USER.',
        );
      break;
    case 'grantRole':
      noOptions(op, (value) => value !== undefined);
      statements.push(
        same(
          `GRANT ${roleOf(op.role)} TO ${account(op.member.name, op.member.host)}${op.admin ? ' WITH ADMIN OPTION' : ''}`,
        ),
      );
      warnings.push(
        mariadb
          ? 'A role granted to an account is inactive until the account turns it on (SET ROLE) or it is the ' +
              'account’s default role (SET DEFAULT ROLE).'
          : 'A role granted to an account is inactive until it is a default role (SET DEFAULT ROLE) or ' +
              'activate_all_roles_on_login is on.',
      );
      break;
    case 'revokeRole': {
      noOptions(op, (value) => value === true);
      const tail = `${roleOf(op.role)} FROM ${account(op.member.name, op.member.host)}`;
      if (op.admin !== true) statements.push(same(`REVOKE ${tail}`));
      else if (mariadb) statements.push(same(`REVOKE ADMIN OPTION FOR ${tail}`));
      else throw invalid('MySQL can’t revoke only the ADMIN OPTION: revoke the role, then grant it again.');
      break;
    }
    case 'setPassword': {
      const head = `ALTER USER ${account(op.name, op.host)} `;
      const password = identified(op.password, null);
      if (mariadb)
        warnings.push(
          'MariaDB stores this password for mysql_native_password: an account that signs in with another plugin ' +
            'switches to it.',
        );
      statements.push({ sql: head + password.sql, display: head + password.display });
      break;
    }
    case 'setConfig':
      throw invalid(`${engine} has no settings of an account’s own.`);
  }
  return { statements, warnings: [...new Set(warnings)] };
}
