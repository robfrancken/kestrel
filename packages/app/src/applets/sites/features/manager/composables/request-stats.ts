import type { CapturedRequestSummary } from '@suite/contracts';

// The site's request numbers on its Overview (board OutSite v2): requests a minute with a trend, the errors (status 400
// and up, as the Requests tab's filter counts them; hunt 7) since midnight with the most common one, and the slowest
// request, from the newest page of recorded requests. Pure, so the Overview and its tests share them.

const MINUTE = 60_000;
/** The trend's length: one point a minute. */
export const TREND_MINUTES = 15;

/** Requests started in the last minute before `now`, and one count a minute for the trend, oldest first. */
export function perMinute(
  items: readonly CapturedRequestSummary[],
  now: number,
): { count: number; trend: number[] } {
  const trend = new Array<number>(TREND_MINUTES).fill(0);
  for (const item of items) {
    const age = now - Date.parse(item.startedAt);
    if (age < 0 || age >= TREND_MINUTES * MINUTE) continue;
    const slot = TREND_MINUTES - 1 - Math.floor(age / MINUTE);
    trend[slot] = (trend[slot] ?? 0) + 1;
  }
  return { count: trend[TREND_MINUTES - 1] ?? 0, trend };
}

/** Requests since local midnight, and one count an hour so far today for the trend, oldest first. */
export function today(
  items: readonly CapturedRequestSummary[],
  now: Date,
): { count: number; trend: number[] } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const trend = new Array<number>(now.getHours() + 1).fill(0);
  let count = 0;
  for (const item of items) {
    const at = Date.parse(item.startedAt);
    if (at < midnight || at > now.getTime()) continue;
    count++;
    const hour = new Date(at).getHours();
    trend[hour] = (trend[hour] ?? 0) + 1;
  }
  return { count, trend };
}

/** The errors (status 400 and up) since local midnight, and the most common one as "500 on /checkout"'s parts. */
export function errorsToday(
  items: readonly CapturedRequestSummary[],
  now: Date,
): { count: number; top: { status: number; path: string } | null } {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const tally = new Map<string, { status: number; path: string; n: number }>();
  let count = 0;
  for (const item of items) {
    if (item.status === null || item.status < 400 || Date.parse(item.startedAt) < midnight) continue;
    count++;
    // The list's path keeps its query (hunt 7): the most common error is named by the path alone.
    const path = item.path.split('?')[0] ?? item.path;
    const key = `${item.status} ${path}`;
    const seen = tally.get(key) ?? { status: item.status, path, n: 0 };
    seen.n++;
    tally.set(key, seen);
  }
  let top: { status: number; path: string; n: number } | null = null;
  for (const entry of tally.values()) if (top === null || entry.n > top.n) top = entry;
  return { count, top: top && { status: top.status, path: top.path } };
}

/** The slowest finished request: how long it took, its path and how many slow queries it ran. */
export function slowest(
  items: readonly CapturedRequestSummary[],
): { ms: number; path: string; slowQueries: number } | null {
  let found: CapturedRequestSummary | null = null;
  for (const item of items)
    if (item.ms !== null && (found === null || item.ms > (found.ms ?? 0))) found = item;
  return found && { ms: Math.round(found.ms ?? 0), path: found.path, slowQueries: found.counts.slow };
}
