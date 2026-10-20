import { expect } from 'vitest';

import { contract, nextEvent } from './_harness';

// accounts.* (review design §3.2, §3.6). Owner: WP 14.2, which runs the core against the fake GitHub
// (test/fake-github): its device flow approves after the first poll, and it refuses tokens that start with `bad`, as
// the mock does.

contract('accounts', ({ test }) => {
  test(
    'starts signed out',
    async ({ core }) => {
      expect(await core.accounts.list()).toEqual([]);
    },
    { mockOnly: '14.2' },
  );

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
    { mockOnly: '14.2', timeout: 10_000 },
  );

  test(
    'adds a token account, tests it, and signs it out',
    async ({ core, openWindow }) => {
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
    },
    { mockOnly: '14.2' },
  );

  test(
    'keeps one account per host: signing in again replaces it',
    async ({ core }) => {
      await core.accounts.addToken({ kind: 'github', token: 'ghp_first' });
      const second = await core.accounts.addToken({ kind: 'github', token: 'ghp_second' });
      expect((await core.accounts.list()).map((a) => a.id)).toEqual([second.id]);
    },
    { mockOnly: '14.2' },
  );

  test(
    'refuses a token the host rejects with AUTH_FAILED, never repeats the token, and saves nothing',
    async ({ core }) => {
      const token = 'bad_token_c0ntract';
      const error: unknown = await core.accounts.addToken({ kind: 'github', token }).then(
        () => null,
        (refused: unknown) => refused,
      );
      expect(error).toMatchObject({ code: 'AUTH_FAILED' });
      expect(JSON.stringify(error)).not.toContain(token);
      expect(await core.accounts.list()).toEqual([]);
    },
    { mockOnly: '14.2' },
  );

  test(
    'cancels a sign-in only from the window that started it',
    async ({ core, openWindow }) => {
      const flow = await core.accounts.signIn.start({ kind: 'github', clientId: 'Iv1.pending' });
      await expect(openWindow('other').accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject(
        {
          code: 'NOT_FOUND',
        },
      );
      await core.accounts.signIn.cancel({ flowId: flow.flowId });
      await expect(core.accounts.signIn.cancel({ flowId: flow.flowId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '14.2' },
  );

  test(
    'answers NOT_FOUND for an unknown account',
    async ({ core }) => {
      await expect(core.accounts.test({ accountId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      await expect(core.accounts.remove({ accountId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    },
    { mockOnly: '14.2' },
  );

  test('refuses a host that is not a DNS name, and a token with spaces', async ({ core }) => {
    await expect(core.accounts.signIn.start({ kind: 'github', host: 'localhost' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(core.accounts.addToken({ kind: 'github', token: 'ghp a b' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
  });
});
