import { DEFAULT_ACCOUNT_HOST, suiteError, type Account, type AccountKind } from '@suite/contracts';

import { MOCK_LOGIN } from '../fixtures/review';
import type { MockState } from './state';

// Code-host sign-ins in the mock (review design §3.2, §5.2): the twin of the core's accounts service, without a
// network. The `review` scenario starts signed in as ana on github.com; every other scenario starts signed out.
// Accounts live in memory only, as memory-only accounts do in the core.

/** How long the mock's device flow waits before the user "approves" it on the verification page. */
export const SIGN_IN_MS = 2_000;

// The GitHub user the mock signs in as lives with the GitHub fixtures, which the fake GitHub shares.
export { MOCK_LOGIN };

const SIX_MONTHS_MS = 182 * 86_400_000;

const stores = new WeakMap<MockState, Map<string, Account>>();

/** Every account, by id; seeded on first use from the scenario. */
export function mockAccounts(mock: MockState): Map<string, Account> {
  let accounts = stores.get(mock);
  if (!accounts) {
    accounts = new Map();
    stores.set(mock, accounts);
    if (mock.scenario.accounts) {
      const account = newAccount(mock, {
        kind: 'github',
        host: DEFAULT_ACCOUNT_HOST,
        auth: 'app',
        memoryOnly: false,
      });
      accounts.set(account.id, account);
    }
  }
  return accounts;
}

export function newAccount(
  mock: MockState,
  options: Pick<Account, 'kind' | 'host' | 'auth' | 'memoryOnly'>,
): Account {
  return {
    id: mock.id(),
    ...options,
    ...MOCK_LOGIN,
    state: 'ok',
    refreshExpiresAt:
      options.auth === 'app' ? new Date(mock.now().getTime() + SIX_MONTHS_MS).toISOString() : null,
  };
}

/** Saves `account`, replacing the one for the same kind and host (one account per host). */
export function saveAccount(mock: MockState, account: Account): void {
  const accounts = mockAccounts(mock);
  const previous = accountFor(mock, account.kind, account.host);
  if (previous) accounts.delete(previous.id);
  accounts.set(account.id, account);
  if (previous) mock.events.broadcast('accounts.changed', { accountId: previous.id, reason: 'removed' });
  mock.events.broadcast('accounts.changed', { accountId: account.id, reason: 'created' });
}

export function accountFor(mock: MockState, kind: AccountKind, host: string): Account | null {
  return [...mockAccounts(mock).values()].find((a) => a.kind === kind && a.host === host) ?? null;
}

export function accountById(mock: MockState, accountId: string): Account {
  const account = mockAccounts(mock).get(accountId);
  if (!account) throw suiteError('NOT_FOUND', `Account ${accountId} not found`);
  return account;
}

/** The account a request to `host` signs with: ACCOUNT_REQUIRED without one, AUTH_FAILED when it expired. */
export function requireAccount(mock: MockState, host: string): Account {
  const account = accountFor(mock, 'github', host);
  if (!account) throw suiteError('ACCOUNT_REQUIRED', `Sign in to ${host} first`, { data: { host } });
  if (account.state === 'expired')
    throw suiteError('AUTH_FAILED', `The sign-in to ${host} has expired`, { data: { reason: 'expired' } });
  return account;
}
