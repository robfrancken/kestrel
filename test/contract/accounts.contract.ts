import { useTestGitHub, useTestGitLab } from '@suite/core';
import { startFakeGitHub, type FakeGitHub } from '@suite/fake-github';
import { startFakeGitLab, type FakeGitLab } from '@suite/fake-gitlab';
import { afterAll, beforeAll, expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// accounts.* (review design §3.2, §3.6). Owner: WP 14.2. The core signs in to the fake GitHub (test/fake-github) on
// loopback: its device flow approves on the first poll, and it refuses tokens that start with `bad`, as the mock does.
// Review Phase 3 plan §3.3.7: gitlab.com is the fake GitLab (test/fake-gitlab), whose `glbot-` tokens are a bot's.

let fake: FakeGitHub;
let gitlab: FakeGitLab;
beforeAll(async () => {
  fake = await startFakeGitHub();
  useTestGitHub(fake.url);
  gitlab = await startFakeGitLab();
  useTestGitLab(gitlab.url);
});
afterAll(async () => {
  useTestGitHub(null);
  useTestGitLab(null);
  await Promise.all([fake.close(), gitlab.close()]);
});

contract('accounts', ({ test }) => {
  test('starts signed out', async ({ core }) => {
    expect(await core.accounts.list()).toEqual([]);
  });

  test(
    'signs in with the device flow: the code goes to the asking window, the account to every window',
    async ({ core, openWindow }) => {
      const other = openWindow('other');
      const created = nextEvent(other, 'accounts.changed', 5_000);
      const done = new Promise<string | undefined>((resolve) => {
        const off = core.on('accounts.signIn.changed', (change) => {
          if (change.state === 'waiting' || change.state === 'slowDown') return;
          off();
          resolve(change.state === 'done' ? change.accountId : undefined);
        });
      });
      const flow = await core.accounts.signIn.start({ kind: 'github' });
      expect(flow.userCode).not.toBe('');
      expect(flow.verificationUri).toMatch(/^https?:\/\//);
      expect(flow).not.toHaveProperty('deviceCode');
      const accountId = await done;
      expect(accountId).toBeDefined();
      expect(await created).toEqual({ accountId, reason: 'created' });
      const [account] = await core.accounts.list();
      expect(account).toMatchObject({
        id: accountId,
        kind: 'github',
        host: 'github.com',
        auth: 'app',
        state: 'ok',
      });
      expect(account!.refreshExpiresAt).not.toBeNull();
    },
    { timeout: 10_000 },
  );

  test('adds a token account, tests it, and signs it out', async ({ core, openWindow }) => {
    const account = await core.accounts.addToken({
      kind: 'github',
      token: 'ghp_contract',
      memoryOnly: true,
    });
    expect(account).toMatchObject({ kind: 'github', host: 'github.com', auth: 'token', memoryOnly: true });
    expect(JSON.stringify(account)).not.toContain('ghp_contract');
    const tested = await core.accounts.test({ accountId: account.id });
    expect(tested.login).toBe(account.login);
    expect(tested.rateLimit.remaining).toBeGreaterThanOrEqual(0);
    const removed = nextEvent(openWindow('other'), 'accounts.changed');
    await core.accounts.remove({ accountId: account.id });
    expect(await removed).toEqual({ accountId: account.id, reason: 'removed' });
    expect(await core.accounts.list()).toEqual([]);
  });

  test('keeps one account per host: signing in again replaces it', async ({ core }) => {
    await core.accounts.addToken({ kind: 'github', token: 'ghp_first' });
    const second = await core.accounts.addToken({ kind: 'github', token: 'ghp_second' });
    expect((await core.accounts.list()).map((a) => a.id)).toEqual([second.id]);
  });

  test('refuses a token the host rejects with AUTH_FAILED, never repeats the token, and saves nothing', async ({
    core,
  }) => {
    const token = 'bad_token_c0ntract';
    const error: unknown = await core.accounts.addToken({ kind: 'github', token }).then(
      () => null,
      (refused: unknown) => refused,
    );
    expect(error).toMatchObject({ code: 'AUTH_FAILED' });
    expect(JSON.stringify(error)).not.toContain(token);
    expect(await core.accounts.list()).toEqual([]);
  });

  test('cancels a sign-in only from the window that started it', async ({ core, openWindow }) => {
    const flow = await core.accounts.signIn.start({ kind: 'github', clientId: 'Iv1.pending' });
    await expect(openWindow('other').accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await core.accounts.signIn.cancel({ flowId: flow.flowId });
    await expect(core.accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('answers NOT_FOUND for an unknown account', async ({ core }) => {
    await expect(core.accounts.test({ accountId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.accounts.remove({ accountId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  // Review Phase 3 plan §3.3.2 (2.33.0).
  test('signs in to gitlab.com with a token, refusing a bot token and a host another kind uses', async ({
    core,
  }) => {
    const gitlab = await core.accounts.addToken({ kind: 'gitlab', token: 'glpat-contract' });
    expect(gitlab).toMatchObject({ kind: 'gitlab', host: 'gitlab.com', auth: 'token' });
    await expect(core.accounts.addToken({ kind: 'gitlab', token: 'glbot-contract' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'botToken' },
    });
    await expect(
      core.accounts.addToken({ kind: 'github', host: 'gitlab.com', token: 'ghp_contract' }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'hostKindTaken' } });
  });

  test('refuses a host that is not a DNS name, and a token with spaces', async ({ core }) => {
    await expect(core.accounts.signIn.start({ kind: 'github', host: 'localhost' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.accounts.addToken({ kind: 'github', token: 'ghp a b' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
