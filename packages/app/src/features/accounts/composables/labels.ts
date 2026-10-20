import type { Account } from '@suite/contracts';

// How Settings → Accounts words an account (review design §4.1). Dates and times use Intl in the
// system's locale, as shared/dates.ts does.

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
const TIME = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });

export const formatDate = (iso: string): string => DATE.format(new Date(iso));
export const formatTime = (iso: string): string => TIME.format(new Date(iso));

/** The locale key and parameters of an account's expiry line. */
export function expiryOf(account: Account): { key: string; date?: string } {
  if (account.state === 'expired') return { key: 'accounts.expiry.expired' };
  if (account.memoryOnly) return { key: 'accounts.expiry.memoryOnly' };
  if (account.refreshExpiresAt === null) return { key: `accounts.expiry.${account.auth}Unknown` };
  return { key: 'accounts.expiry.until', date: account.refreshExpiresAt };
}

/**
 * Where the user revokes what {brand} holds on the host itself: signing out can't, because revoking an App's
 * authorization needs its client secret (review design §3.2). A device-flow sign-in is an authorized GitHub App; a
 * token is revoked from the token list.
 */
export const revokeUrl = (account: Pick<Account, 'host' | 'auth'>): string =>
  `https://${account.host}/settings/${account.auth === 'app' ? 'apps/authorizations' : 'tokens'}`;
