import { describe, expect, it } from 'vitest';

import {
  ACCOUNT_KINDS,
  ACCOUNTS_MAX,
  AccountSchema,
  CORE_EVENTS,
  CORE_METHODS,
  defaultAccountHost,
  DeviceFlowSchema,
} from '../index';

// Review design §3.2 and §3.6: what accounts.* accepts, and that no credential ever comes back.

const start = CORE_METHODS['accounts.signIn.start'].params;
const addToken = CORE_METHODS['accounts.addToken'].params;

const account = {
  id: 'a1',
  kind: 'github',
  host: 'github.com',
  login: 'ana',
  name: 'Ana',
  auth: 'app',
  state: 'ok',
  refreshExpiresAt: '2027-04-21T10:00:00.000Z',
  tokenExpiresAt: null,
  memoryOnly: false,
};

describe('accounts (review design §3.6)', () => {
  it('signs in to github.com by default, or to a host typed in any case', () => {
    expect(start.parse({ kind: 'github' })).toEqual({ kind: 'github' });
    expect(start.parse({ kind: 'github', host: ' GitHub.Acme.Internal ' }).host).toBe('github.acme.internal');
    expect(start.parse({ kind: 'github', host: 'acme.ghe.com', clientId: 'Iv23liAbC.1-2_3' })).toMatchObject({
      clientId: 'Iv23liAbC.1-2_3',
    });
  });

  it('refuses hosts that are not a DNS name with a dot, and client ids with odd characters', () => {
    for (const host of [
      'localhost',
      'https://github.com',
      'github.com/acme',
      'git hub.com',
      '-x.com',
      'a..com',
    ])
      expect(start.safeParse({ kind: 'github', host }).success, host).toBe(false);
    // Never an IP literal: a token goes only to a named host.
    for (const host of ['127.0.0.1', '169.254.169.254', '10.0.0.5', '1.2.3.4'])
      expect(start.safeParse({ kind: 'github', host }).success, host).toBe(false);
    expect(start.safeParse({ kind: 'github', host: 'git1.acme2.io' }).success).toBe(true);
    expect(start.safeParse({ kind: 'bitbucket' }).success).toBe(false);
    expect(start.safeParse({ kind: 'github', clientId: 'id with space' }).success).toBe(false);
    expect(start.safeParse({ kind: 'github', clientId: 'x'.repeat(101) }).success).toBe(false);
  });

  it('signs in to GitLab too, on gitlab.com by default (review Phase 3 plan §6.1)', () => {
    expect(ACCOUNT_KINDS).toEqual(['github', 'gitlab']);
    expect(start.parse({ kind: 'gitlab' })).toEqual({ kind: 'gitlab' });
    expect(start.parse({ kind: 'gitlab', host: 'GitLab.Acme.Dev' }).host).toBe('gitlab.acme.dev');
    expect(addToken.parse({ kind: 'gitlab', token: 'glpat-abc123' }).kind).toBe('gitlab');
    expect(defaultAccountHost('github')).toBe('github.com');
    expect(defaultAccountHost('gitlab')).toBe('gitlab.com');
  });

  it("gives a Phase 2 account no token expiry, and keeps a GitLab token's", () => {
    const phase2: Record<string, unknown> = { ...account };
    delete phase2['tokenExpiresAt'];
    expect(AccountSchema.parse(phase2).tokenExpiresAt).toBeNull();
    const gitlab = { ...account, kind: 'gitlab', host: 'gitlab.com', auth: 'token', refreshExpiresAt: null };
    expect(
      AccountSchema.parse({ ...gitlab, tokenExpiresAt: '2026-12-01T00:00:00.000Z' }).tokenExpiresAt,
    ).toBe('2026-12-01T00:00:00.000Z');
  });

  it('takes a token of printable ASCII without spaces, trimmed', () => {
    expect(addToken.parse({ kind: 'github', token: ' ghp_abc123 \n' }).token).toBe('ghp_abc123');
    for (const token of ['', 'ghp abc', 'ghp_é', 'x'.repeat(1025)])
      expect(addToken.safeParse({ kind: 'github', token }).success, token).toBe(false);
  });

  it('returns accounts without any credential field, and at most ACCOUNTS_MAX', () => {
    expect(AccountSchema.parse({ ...account, accessToken: 'ghu_secret' })).toEqual(account);
    expect(CORE_METHODS['accounts.list'].result.parse([account])).toEqual([account]);
    const many = Array.from({ length: ACCOUNTS_MAX + 1 }, () => account);
    expect(CORE_METHODS['accounts.list'].result.safeParse(many).success).toBe(false);
    expect(AccountSchema.safeParse({ ...account, login: 'x'.repeat(101) }).success).toBe(false);
  });

  it('returns the device flow with an http(s) verification page', () => {
    const flow = {
      flowId: 'f1',
      userCode: 'WDJB-MJHT',
      verificationUri: 'https://github.com/login/device',
      expiresAt: '2026-10-21T10:15:00.000Z',
      intervalSeconds: 5,
    };
    expect(DeviceFlowSchema.parse({ ...flow, deviceCode: 'secret' })).toEqual(flow);
    expect(DeviceFlowSchema.safeParse({ ...flow, verificationUri: 'javascript:alert(1)' }).success).toBe(
      false,
    );
    expect(DeviceFlowSchema.safeParse({ ...flow, intervalSeconds: 0 }).success).toBe(false);
  });

  it('sends sign-in progress to the asking window and account changes to every window', () => {
    expect(CORE_EVENTS['accounts.signIn.changed'].routing).toBe('origin');
    expect(CORE_EVENTS['accounts.changed'].routing).toBe('broadcast');
    const changed = CORE_EVENTS['accounts.signIn.changed'].payload;
    expect(changed.safeParse({ flowId: 'f1', state: 'slowDown' }).success).toBe(true);
    expect(
      changed.safeParse({
        flowId: 'f1',
        state: 'failed',
        error: { code: 'CONNECTION_TIMEOUT', message: 'Timed out', retryable: true },
      }).success,
    ).toBe(true);
    expect(changed.safeParse({ flowId: 'f1', state: 'approved' }).success).toBe(false);
    expect(
      CORE_EVENTS['accounts.changed'].payload.safeParse({ accountId: 'a1', reason: 'expired' }).success,
    ).toBe(true);
  });
});
