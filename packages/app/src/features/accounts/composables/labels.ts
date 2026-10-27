import type { Account } from '@suite/contracts';

// How Settings → Accounts words an account (review design §4.1). Dates and times use Intl in the
// system's locale, as shared/dates.ts does.

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

export const formatDate = (iso: string): string => DATE.format(new Date(iso));
export const formatTime = (iso: string): string => TIME.format(new Date(iso));

/**
 * Whether the account can't be used: its refresh failed, or (review Phase 3 plan §3.3.2) a pasted GitLab token is past
 * its own expiry, which GitLab told the core.
 */
export const isExpired = (account: Account, now: Date = new Date()): boolean =>
  account.state === 'expired' ||
  (account.tokenExpiresAt !== null && Date.parse(account.tokenExpiresAt) <= now.getTime());

/** The locale key and parameters of an account's expiry line. */
export function expiryOf(account: Account, now: Date = new Date()): { key: string; date?: string } {
  if (account.tokenExpiresAt !== null)
    return {
      key: isExpired(account, now) ? 'accounts.expiry.tokenExpired' : 'accounts.expiry.tokenUntil',
      date: account.tokenExpiresAt,
    };
  if (account.state === 'expired') return { key: 'accounts.expiry.expired' };
  if (account.memoryOnly) return { key: 'accounts.expiry.memoryOnly' };
  if (account.refreshExpiresAt === null) return { key: `accounts.expiry.${account.auth}Unknown` };
  return { key: 'accounts.expiry.until', date: account.refreshExpiresAt };
}

/**
 * Where the user revokes what {brand} holds on the host itself. On GitHub signing out can't, because revoking an
 * App's authorization needs its client secret (review design §3.2): a device-flow sign-in is an authorized GitHub App,
 * a token is revoked from the token list. On GitLab signing out revokes a sign-in made with a code (review Phase 3
 * plan §3.3.2), so the applications page is where to check; a pasted token stays until it is revoked there.
 */
export function revokeUrl(account: Pick<Account, 'kind' | 'host' | 'auth'>): string {
  if (account.kind === 'gitlab')
    return `https://${account.host}/-/user_settings/${account.auth === 'app' ? 'applications' : 'personal_access_tokens'}`;
  return `https://${account.host}/settings/${account.auth === 'app' ? 'apps/authorizations' : 'tokens'}`;
}
