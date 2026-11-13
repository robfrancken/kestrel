import type { DbPrincipal, PrincipalRef, PrivilegeGrant, SecurityOperation } from '@suite/contracts';

import { visibleControls } from '#app/shared/controls';
import type { StagedChange } from './changes';

// What the tab shows of server text (WP 5.11 plan §3): every account, role, object and setting name goes through
// visibleControls, so a bidi override or a control character shows as an escape, never as layout.

/** `name` or `name@host`, as text. */
export const accountLabel = (ref: { name: string; host?: string | null | undefined }): string =>
  visibleControls(ref.host === undefined || ref.host === null ? ref.name : `${ref.name}@${ref.host}`);

/**
 * An account in a few words (UI-15, board NebUsers), in place of a row of pills: "Account · signs in · superuser",
 * "Role · you", "Account · can't sign in · locked". The `users.list.*` keys, joined by " · ".
 */
export function principalWords(principal: DbPrincipal, t: (key: string) => string): string {
  const keys = [
    principal.kind === 'role' ? 'users.list.role' : 'users.list.user',
    principal.canLogin ? 'users.list.canLogin' : principal.kind === 'role' ? null : 'users.list.cantLogin',
    principal.attributes['superuser'] === true ? 'users.list.superuser' : null,
    principal.locked === true ? 'users.list.locked' : null,
    principal.current ? 'users.list.you' : null,
  ];
  return keys.flatMap((key) => (key === null ? [] : [t(key)])).join(' · ');
}

/** A grant target, as text, with the locale keys for the ones that have no name of their own. */
export function targetLabel(
  object: PrivilegeGrant['object'],
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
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
