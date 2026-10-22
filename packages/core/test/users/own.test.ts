import type { PrincipalRef, PrivilegeGrant, SecurityCapabilities, SecurityOperation } from '@suite/contracts';
import { createFakeDriver } from '@suite/driver-api';
import { describe, expect, it } from 'vitest';

import { checkOwnAccount, ownAccountWarnings } from '#core/users/own';

// The connection's own account (WP 5.11 plan §2.7, Task 4.3): nothing that would stop it signing in or managing
// accounts again, judged as §2.5 judges a narrowing change; a new password is allowed, with a warning.

const fakeSecurity = createFakeDriver().descriptor.info.capabilities.security;
const withHosts: SecurityCapabilities | undefined = fakeSecurity && { ...fakeSecurity, hosts: true };
const me = { name: 'alice' };
const grant = (principal: { name: string; host?: string }): PrivilegeGrant => ({
  principal,
  privilege: 'SELECT',
  grantable: false,
  grantor: null,
  object: { kind: 'database', name: 'shop', pattern: null },
});
const refused = (ops: SecurityOperation[], current: PrincipalRef = me, security = fakeSecurity) =>
  expect(() => checkOwnAccount(ops, current, security)).toThrow(
    expect.objectContaining({ code: 'INVALID_INPUT', data: { reason: 'ownAccount' } }),
  );
const allowed = (ops: SecurityOperation[], current: PrincipalRef = me, security = fakeSecurity) =>
  expect(() => checkOwnAccount(ops, current, security)).not.toThrow();

const LOCK_OUTS: [string, SecurityOperation][] = [
  ['a drop', { kind: 'dropPrincipal', name: 'alice' }],
  ['a rename', { kind: 'alterPrincipal', name: 'alice', patch: { name: 'alice2' } }],
  ['no login', { kind: 'alterPrincipal', name: 'alice', patch: { canLogin: false } }],
  [
    'a connection limit',
    { kind: 'alterPrincipal', name: 'alice', patch: { attributes: { connectionLimit: 1 } } },
  ],
  ['superuser off', { kind: 'alterPrincipal', name: 'alice', patch: { attributes: { superuser: false } } }],
  ['a revoke', { kind: 'revoke', grants: [grant(me)] }],
  ['a role revoke', { kind: 'revokeRole', role: { name: 'admins' }, member: me }],
];

describe('checkOwnAccount', () => {
  it.each(LOCK_OUTS)('refuses %s of its own account', (_, op) => refused([op]));

  it('finds one hidden at the end of a batch of 200', () => {
    const others: SecurityOperation[] = Array.from({ length: 199 }, (_, i) => ({
      kind: 'dropPrincipal',
      name: `other${i}`,
    }));
    refused([...others, { kind: 'dropPrincipal', name: 'alice' }]);
    allowed(others);
  });

  it('allows widening its own account, and anything on another one', () => {
    allowed([
      {
        kind: 'alterPrincipal',
        name: 'alice',
        patch: { canLogin: true, attributes: { connectionLimit: -1 } },
      },
      { kind: 'grant', grants: [grant(me)] },
      { kind: 'grantRole', role: { name: 'admins' }, member: me },
      { kind: 'revokeRole', role: me, member: { name: 'bob' } },
      { kind: 'setPassword', name: 'alice', password: 'n3w-Password' },
      ...LOCK_OUTS.map(
        ([, op]) => JSON.parse(JSON.stringify(op).replaceAll('alice', 'bob')) as SecurityOperation,
      ),
    ]);
  });

  it('tells accounts apart by host where the engine has hosts, a missing host being %', () => {
    const current = { name: 'app', host: '%' };
    refused([{ kind: 'dropPrincipal', name: 'app' }], current, withHosts);
    refused([{ kind: 'dropPrincipal', name: 'app', host: '%' }], current, withHosts);
    allowed([{ kind: 'dropPrincipal', name: 'app', host: 'localhost' }], current, withHosts);
    refused(
      [{ kind: 'dropPrincipal', name: 'app', host: 'LOCALHOST' }],
      { name: 'app', host: 'localhost' },
      withHosts,
    );
  });
});

describe('ownAccountWarnings', () => {
  it('says the saved connection keeps the old password', () => {
    expect(
      ownAccountWarnings([{ kind: 'setPassword', name: 'alice', password: 'x' }], me, fakeSecurity),
    ).toEqual(['The saved connection still uses the old password: update it in the connection’s settings.']);
    expect(
      ownAccountWarnings([{ kind: 'setPassword', name: 'bob', password: 'x' }], me, fakeSecurity),
    ).toEqual([]);
  });
});
