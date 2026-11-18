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

describe('review of #232', () => {
  it('ignores a host where the engine has none, so a host can’t hide the own account (blocking 1)', () => {
    for (const op of [
      { kind: 'alterPrincipal', name: 'alice', host: 'x', patch: { canLogin: false } },
      {
        kind: 'alterPrincipal',
        name: 'alice',
        host: 'x',
        patch: { attributes: { validUntil: '2000-01-01' } },
      },
      { kind: 'dropPrincipal', name: 'alice', host: 'x' },
      { kind: 'revoke', grants: [grant({ name: 'alice', host: 'x' })] },
    ] satisfies SecurityOperation[])
      refused([op]);
  });

  it('refuses taking a membership option from the own account (blocking 2)', () => {
    for (const option of ['admin', 'inherit', 'set'] as const)
      refused([{ kind: 'grantRole', role: { name: 'admins' }, member: me, [option]: false }]);
    allowed([
      { kind: 'grantRole', role: { name: 'admins' }, member: me, admin: true, inherit: true, set: true },
    ]);
    allowed([{ kind: 'grantRole', role: { name: 'admins' }, member: { name: 'bob' }, admin: false }]);
  });

  it('refuses an empty password for the own account, which would remove it (blocking 3)', () => {
    refused([{ kind: 'setPassword', name: 'alice', password: '' }]);
    allowed([{ kind: 'setPassword', name: 'bob', password: '' }]);
  });

  it('refuses settings that can lock the app out of its own account, and warns about the rest (item 7)', () => {
    const setting = (parameter: string, value: string | null, name = 'alice'): SecurityOperation => ({
      kind: 'setConfig',
      name,
      parameter,
      value,
    });
    for (const [parameter, value] of [
      ['default_transaction_read_only', 'on'],
      ['role', 'readers'],
      ['session_authorization', 'bob'],
      ['statement_timeout', '100'],
      ['statement_timeout', '2s'],
      ['idle_session_timeout', '3s'],
      ['statement_timeout', 'soon'],
    ] as const)
      refused([setting(parameter, value)]);
    for (const [parameter, value] of [
      ['statement_timeout', '0'],
      ['statement_timeout', '30s'],
      ['idle_session_timeout', '1h'],
      ['default_transaction_read_only', null],
      ['search_path', 'app'],
    ] as const)
      allowed([setting(parameter, value)]);
    allowed([setting('default_transaction_read_only', 'on', 'bob')]);
    expect(ownAccountWarnings([setting('search_path', 'app')], me, fakeSecurity)).toEqual([
      'This changes the settings of the connection’s own account (search_path), from its next sign-in.',
    ]);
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
