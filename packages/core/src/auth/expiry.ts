// When a minted token is taken to stop working (WP 5.19 §3.5, review of #512 item 2): what it says, if that is after
// now and no more than 24 hours ahead; otherwise 15 minutes from now.

const LIFETIME_MAX_MS = 24 * 60 * 60 * 1000;
const LIFETIME_DEFAULT_MS = 15 * 60 * 1000;

/** `expiresAt` (epoch ms) when `now < expiresAt ≤ now + 24 h`, else `now + 15 min`. */
export function clampExpiry(expiresAt: number | null, now: number): number {
  return expiresAt !== null &&
    Number.isFinite(expiresAt) &&
    expiresAt > now &&
    expiresAt <= now + LIFETIME_MAX_MS
    ? expiresAt
    : now + LIFETIME_DEFAULT_MS;
}
