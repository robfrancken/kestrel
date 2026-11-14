import { ACCOUNT_KINDS, suiteError, type Account, type AccountKind, type RepoRef } from '@suite/contracts';

import type { AccountsApi } from '#core/accounts/api';
import type { NotificationsService } from '#core/notifications/service';
import type { EventBus, Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import type { HostingApi } from './hosting/api';
import type { StepSuggester } from './suggest';

// What the review service (review design §3.1) works with: the app store, the accounts that sign its requests and the
// code hosts' clients over them (both injectable, so the tests run on in-memory ones), and a clock.

/**
 * beyond spec §3.7: the accounts service also lists its accounts (as accounts.list does), so review.repositories.list
 * can find an account's host by its id; and names the App client ID an App sign-in used, so the deploy gate counts
 * only that App's check runs (review Phase 2 plan §1.2 item 3).
 */
export interface ReviewAccounts extends AccountsApi {
  list(): Account[];
  appClientId(accountId: string): string | null;
}

export interface ReviewDeps {
  store: AppStore;
  events: EventBus;
  logger: Logger;
  timeline: Pick<TimelineService, 'append'>;
  /** What the watcher posts when a tested pull request moves (review Phase 2 plan §3.3). */
  notifications: Pick<NotificationsService, 'post'>;
  accounts: ReviewAccounts;
  /** The client of a kind of code host (Phase 3 plan §3.3.4): each service asks for its account's. */
  hosting: (kind: AccountKind) => HostingApi;
  /** The OS and its version, as a session's environment names it ("macOS 26"). */
  os: string;
  now: () => Date;
  newId: () => string;
  /** Where screenshots are kept: `<dataDir>/review/evidence` (review Phase 2 plan §3.4). */
  evidenceDir: string;
  /** Phase 3 plan §3.2.4: what asking AI for steps would send, from the AI layer (core/src/ai). */
  suggester: StepSuggester;
}

/** The account that signs in to `host`, of whichever kind (one kind per host); null when there is none. */
export function accountFor(accounts: Pick<AccountsApi, 'forHost'>, host: string): Account | null {
  for (const kind of ACCOUNT_KINDS) {
    const account = accounts.forHost(kind, host);
    if (account) return account;
  }
  return null;
}

/** The account for the repository's host; ACCOUNT_REQUIRED (data.host) when there is none. */
export function requireAccount(accounts: Pick<AccountsApi, 'forHost'>, host: string): Account {
  const account = accountFor(accounts, host);
  if (!account) throw suiteError('ACCOUNT_REQUIRED', `Sign in to ${host} first`, { data: { host } });
  return account;
}

/** The account for the repository's host and its code host's client; ACCOUNT_REQUIRED when there is no account. */
export function requireHost(
  deps: Pick<ReviewDeps, 'accounts' | 'hosting'>,
  host: string,
): { account: Account; api: HostingApi } {
  const account = requireAccount(deps.accounts, host);
  return { account, api: deps.hosting(account.kind) };
}

/** GitHub logins are case-insensitive. */
export const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** The same repository: owner and name compare case-insensitively, as the code hosts compare them. */
export const sameRepository = (a: RepoRef, b: RepoRef): boolean =>
  a.host === b.host &&
  a.owner.toLowerCase() === b.owner.toLowerCase() &&
  a.name.toLowerCase() === b.name.toLowerCase();
