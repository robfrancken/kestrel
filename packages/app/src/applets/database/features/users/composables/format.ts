import type { DbPrincipal, PrincipalRef, PrivilegeGrant, SecurityOperation } from '@suite/contracts';

import { visibleControls } from '#app/shared/controls';
import type { StagedChange } from './changes';

// What the tab shows of server text (WP 5.11 plan §3): every account, role, object and setting name goes through
// visibleControls, so a bidi override or a control character shows as an escape, never as layout.

/** `name` or `name@host`, as text. */
export const accountLabel = (ref: { name: string; host?: string | null | undefined }): string =>
  visibleControls(ref.host === undefined || ref.host === null ? ref.name : `${ref.name}@${ref.host}`);

/**
 * An account's facts in a few words (UI-15, board NebUsers; UI-27: chips in its detail): "Account · signs in · superuser",
 * "Role · you", "Account · can't sign in · locked". The `users.list.*` keys, joined by " · ".
 */
export function principalFacts(principal: DbPrincipal, t: (key: string) => string): string[] {
  const keys = [
    principal.kind === 'role' ? 'users.list.role' : 'users.list.user',
    principal.canLogin ? 'users.list.canLogin' : principal.kind === 'role' ? null : 'users.list.cantLogin',
    principal.attributes['superuser'] === true ? 'users.list.superuser' : null,
    principal.locked === true ? 'users.list.locked' : null,
    principal.current ? 'users.list.you' : null,
  ];
  return keys.flatMap((key) => (key === null ? [] : [t(key)]));
}

/** The same facts in one line, joined by " · " (the account list). */
export const principalWords = (principal: DbPrincipal, t: (key: string) => string): string =>
  principalFacts(principal, t).join(' · ');

/** An account's access in one word (UI-27, board NebUsers): its badge in the list. */
export type Access = 'owner' | 'schema' | 'readWrite' | 'readOnly';

const SCHEMA = new Set([
  'ALL PRIVILEGES',
  'ALL',
  'CREATE',
  'ALTER',
  'DROP',
  'INDEX',
  'REFERENCES',
  'TRIGGER',
]);
const WRITE = new Set(['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE']);

/**
 * What an account may do, in one word: the owner for a superuser; else, from its own grants in the chosen database,
 * schema changes, then writes, then reads alone. Null with no grants, or before they are read.
 */
export function accessOf(principal: DbPrincipal, grants: readonly PrivilegeGrant[] | null): Access | null {
  if (principal.attributes['superuser'] === true) return 'owner';
  if (!grants) return null;
  const own = grants
    .filter((g) => g.principal.name === principal.name && (g.principal.host ?? null) === principal.host)
    .map((g) => g.privilege.toUpperCase());
  if (own.some((p) => SCHEMA.has(p))) return 'schema';
  if (own.some((p) => WRITE.has(p))) return 'readWrite';
  return own.includes('SELECT') ? 'readOnly' : null;
}

/** What an access level can't do, as `users.cannot.*` keys (UI-27, board NebUsers: the cross rows). */
export function cannotDo(access: Access | null): ('changeAnything' | 'changeSchema')[] {
  if (access === 'readOnly') return ['changeAnything'];
  if (access === 'readWrite') return ['changeSchema'];
  return [];
}

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** What an account may do on one thing, in words, with the privileges it holds there. */
export interface CanLine {
  key: string;
  words: string;
  privileges: string;
}

const WRITES = ['INSERT', 'UPDATE', 'DELETE'];

/** A grant target inside a sentence: "every table in public", "database shop", "analytics.daily_sales". */
function targetWords(object: PrivilegeGrant['object'], t: Translate): string {
  if (object.kind === 'object') return targetLabel(object, t);
  if (object.kind === 'global') return t('users.can.target.server');
  if (object.kind === 'database')
    return object.pattern !== null
      ? t('users.can.target.pattern', { pattern: visibleControls(object.pattern) })
      : t('users.can.target.database', { name: visibleControls(object.name ?? '') });
  return t(object.pattern === '*' ? 'users.can.target.schemaObjects' : 'users.can.target.schema', {
    name: visibleControls(object.name ?? ''),
  });
}

/** One privilege set as a verb: read, change, add, delete, do anything, use, connect, or null for the privileges. */
function verb(privileges: string[]): string | null {
  const set = new Set(privileges);
  if (set.has('ALL PRIVILEGES') || set.has('ALL')) return 'all';
  if (set.has('SELECT') && WRITES.some((p) => set.has(p))) return 'readWrite';
  if (privileges.every((p) => WRITES.includes(p)) && set.size > 1) return 'write';
  if (set.size !== 1) return null;
  const one: Record<string, string> = {
    SELECT: 'read',
    INSERT: 'insert',
    UPDATE: 'update',
    DELETE: 'delete',
    USAGE: 'use',
    CONNECT: 'connect',
    CREATE: 'create',
  };
  return one[privileges[0] ?? ''] ?? null;
}

/**
 * What `principal` may do, one line per thing it holds privileges on (UI-15, board NebUsers): "Read every table in
 * public", "Read and change analytics.daily_sales", with "SELECT, INSERT, UPDATE" beside it. Its own grants only;
 * what it holds through a role shows in the grid.
 */
export function whatItCanDo(
  grants: readonly PrivilegeGrant[],
  principal: { name: string; host?: string | null },
  t: Translate,
): CanLine[] {
  const byTarget = new Map<string, { object: PrivilegeGrant['object']; privileges: string[] }>();
  for (const grant of grants) {
    if (
      grant.principal.name !== principal.name ||
      (grant.principal.host ?? null) !== (principal.host ?? null)
    )
      continue;
    const key = JSON.stringify(grant.object.kind === 'object' ? grant.object.ref : grant.object);
    const entry = byTarget.get(key) ?? { object: grant.object, privileges: [] };
    if (!entry.privileges.includes(grant.privilege)) entry.privileges.push(grant.privilege);
    byTarget.set(key, entry);
  }
  return [...byTarget].map(([key, { object, privileges }]) => {
    const target = targetWords(object, t);
    const kind = verb(privileges);
    // Privilege names are the server's text: escapes, not layout, like every other name here.
    const listed = privileges.map(visibleControls).join(', ');
    return {
      key,
      words: kind ? t(`users.can.${kind}`, { target }) : t('users.can.other', { privileges: listed, target }),
      privileges: listed,
    };
  });
}

/** A grant target, as text, with the locale keys for the ones that have no name of their own. */
export function targetLabel(object: PrivilegeGrant['object'], t: Translate): string {
  switch (object.kind) {
    case 'global':
      return t('users.target.server');
    case 'database':
      return object.pattern !== null
        ? t('users.target.pattern', { pattern: visibleControls(object.pattern) })
        : t('users.target.database', { name: visibleControls(object.name ?? '') });
    case 'schema':
      return object.pattern === '*'
        ? t('users.target.schemaObjects', { name: visibleControls(object.name ?? '') })
        : t('users.target.schema', { name: visibleControls(object.name ?? '') });
    case 'object':
      return visibleControls(
        object.ref.schema === null ? object.ref.name : `${object.ref.schema}.${object.ref.name}`,
      );
  }
}

const member = (role: PrincipalRef, account: PrincipalRef) => ({
  role: accountLabel(role),
  name: accountLabel(account),
});

/** A staged change, as one line of the tray. */
export function describeChange(
  change: StagedChange,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  const op: SecurityOperation = change.op;
  switch (op.kind) {
    case 'createPrincipal':
      return t(op.principal.kind === 'user' ? 'users.change.createUser' : 'users.change.createRole', {
        name: accountLabel(op.principal),
      });
    case 'alterPrincipal':
      return op.patch.name !== undefined && op.patch.name !== op.name
        ? t('users.change.rename', { name: accountLabel(op), to: visibleControls(op.patch.name) })
        : t('users.change.alter', { name: accountLabel(op) });
    case 'dropPrincipal':
      return t('users.change.drop', { name: accountLabel(op) });
    case 'grant':
    case 'revoke': {
      const [grant] = op.grants;
      if (!grant) return '';
      const params = {
        privilege: grant.privilege,
        target: targetLabel(grant.object, t),
        name: accountLabel(grant.principal),
      };
      if (op.kind === 'grant')
        return t(grant.grantable ? 'users.change.grantOption' : 'users.change.grant', params);
      return t(grant.grantable ? 'users.change.revokeOption' : 'users.change.revoke', params);
    }
    case 'grantRole':
      return t('users.change.grantRole', member(op.role, op.member));
    case 'revokeRole':
      return op.admin === true || op.inherit === true || op.set === true
        ? t('users.change.revokeRoleOption', member(op.role, op.member))
        : t('users.change.revokeRole', member(op.role, op.member));
    case 'setPassword':
      return t('users.change.password', { name: accountLabel(op) });
    case 'setConfig':
      return op.value === null
        ? t('users.change.resetSetting', { parameter: op.parameter, name: accountLabel(op) })
        : t('users.change.setSetting', { parameter: op.parameter, name: accountLabel(op) });
  }
}
