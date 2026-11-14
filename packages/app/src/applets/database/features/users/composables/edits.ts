import type { DbPrincipal, PrincipalDraft, PrincipalRef } from '@suite/contracts';

import { membershipKey, principalKey, settingKey, stage, stageDrop, unstage } from './changes';
import { refOf, type UsersTab } from './tab';

// The edits the tab's forms stage (WP 5.11 plan §2.9), each a change in the tray: an alter (attributes and a rename
// share one, so they run as one statement batch on the account's current name), a new password (its value goes
// straight into the secret box), a new account, a drop, a membership and a setting.

type Patch = Partial<Omit<PrincipalDraft, 'password'>>;

const alterKey = (ref: PrincipalRef): string => JSON.stringify(['alter', principalKey(ref)]);

/** The account's staged alter patch, or null. */
export function stagedPatch(tab: UsersTab, principal: DbPrincipal): Patch | null {
  const found = tab.changes.value.find((change) => change.key === alterKey(refOf(principal)));
  return found?.op.kind === 'alterPrincipal' ? found.op.patch : null;
}

/** Stages the account's attributes (`attributes`, the form's patch) or its new name, keeping the other part. */
export function stageAlter(
  tab: UsersTab,
  principal: DbPrincipal,
  part: { attributes: Patch | null } | { name: string },
): void {
  const ref = refOf(principal);
  const key = alterKey(ref);
  const before = stagedPatch(tab, principal) ?? {};
  const name = 'name' in part ? (part.name === principal.name ? undefined : part.name) : before.name;
  const attributes: Patch = { ...('attributes' in part ? (part.attributes ?? {}) : before) };
  delete attributes.name;
  const patch: Patch = { ...attributes, ...(name === undefined ? {} : { name }) };
  const existing = tab.changes.value.find((change) => change.key === key);
  if (Object.keys(patch).length === 0) {
    if (existing) tab.setChanges(unstage(tab.changes.value, existing.id, tab.box));
    return;
  }
  tab.setChanges(
    stage(
      tab.changes.value,
      { key, principals: [principalKey(ref)], op: { kind: 'alterPrincipal', ...ref, patch }, secretId: null },
      tab.box,
    ),
  );
}

/** Stages a new password for the account, keeping the value only in the secret box. */
export function stagePassword(tab: UsersTab, ref: PrincipalRef, value: string): void {
  const secretId = tab.box.put(value);
  tab.setChanges(
    stage(
      tab.changes.value,
      {
        key: JSON.stringify(['password', principalKey(ref)]),
        principals: [principalKey(ref)],
        op: { kind: 'setPassword', ...ref, password: '' },
        secretId,
      },
      tab.box,
    ),
  );
}

export function stageCreate(
  tab: UsersTab,
  kind: 'user' | 'role',
  account: { name: string; host?: string; password?: string },
): void {
  const ref: PrincipalRef =
    account.host === undefined ? { name: account.name } : { name: account.name, host: account.host };
  const secretId = account.password === undefined ? null : tab.box.put(account.password);
  tab.setChanges(
    stage(
      tab.changes.value,
      {
        key: JSON.stringify(['create', principalKey(ref)]),
        principals: [principalKey(ref)],
        op: {
          kind: 'createPrincipal',
          principal: {
            ...ref,
            kind,
            canLogin: kind === 'user',
            attributes: {},
            ...(secretId === null ? {} : { password: '' }),
          },
        },
        secretId,
      },
      tab.box,
    ),
  );
}

export function stageDropOf(
  tab: UsersTab,
  ref: PrincipalRef,
  options: { reassignTo?: string; dropOwned?: boolean },
): void {
  tab.setChanges(stageDrop(tab.changes.value, { kind: 'dropPrincipal', ...ref, ...options }, tab.box));
}

/** Stages a membership grant with these options, or its revoke. */
export function stageMembership(
  tab: UsersTab,
  role: PrincipalRef,
  member: PrincipalRef,
  change: { grant: { admin?: boolean; inherit?: boolean; set?: boolean } } | 'revoke',
): void {
  tab.setChanges(
    stage(
      tab.changes.value,
      {
        key: membershipKey(role, member),
        principals: [principalKey(member)],
        op:
          change === 'revoke'
            ? { kind: 'revokeRole', role, member }
            : { kind: 'grantRole', role, member, ...change.grant },
        secretId: null,
      },
      tab.box,
    ),
  );
}

export function stageSetting(
  tab: UsersTab,
  ref: PrincipalRef,
  parameter: string,
  value: string | null,
): void {
  tab.setChanges(
    stage(
      tab.changes.value,
      {
        key: settingKey(ref, parameter),
        principals: [principalKey(ref)],
        op: { kind: 'setConfig', name: ref.name, parameter, value },
        secretId: null,
      },
      tab.box,
    ),
  );
}
