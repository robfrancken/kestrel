import { suiteError, type Account } from '@suite/contracts';

import type { AccountsApi } from '#core/accounts/api';
import type { NotificationsService } from '#core/notifications/service';
import type { EventBus, Logger } from '#core/services';
import type { AppStore } from '#core/store/types';
import type { TimelineService } from '#core/timeline/service';
import type { GitHubApi } from './github/api';

// What the review service (review design §3.1) works with: the app store, the accounts that sign its requests and the
// GitHub client over them (both injectable, so the tests run on in-memory ones), and a clock.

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
  github: GitHubApi;
  /** The OS and its version, as a session's environment names it ("macOS 26"). */
  os: string;
  now: () => Date;
  newId: () => string;
  /** Where screenshots are kept: `<dataDir>/review/evidence` (review Phase 2 plan §3.4). */
  evidenceDir: string;
}

/** The account for the repository's host; ACCOUNT_REQUIRED (data.host) when there is none. */
export function requireAccount(accounts: AccountsApi, host: string): Account {
  const account = accounts.forHost('github', host);
  if (!account) throw suiteError('ACCOUNT_REQUIRED', `Sign in to ${host} first`, { data: { host } });
  return account;
}

/** GitHub logins are case-insensitive. */
export const sameLogin = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
