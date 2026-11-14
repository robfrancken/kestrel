import type { SamplesStore } from './store/samples';

// Server observability (WP 16.23): disk-full forecasts. Per mount, a least-squares line over the last 7 days of its
// hourly `disk.used` rollups (percent used). A forecast needs at least 48 hours of points, a rising line and a good fit
// (R² ≥ 0.6); then the days until the line reaches 100%. Pure math over what the store already holds: no remote read.

const DAY_SECONDS = 86_400;
/** The window, and the least a forecast needs of it. */
export const FORECAST_WINDOW_SECONDS = 7 * DAY_SECONDS;
export const FORECAST_POINTS_MIN = 48;
export const FORECAST_FIT_MIN = 0.6;
/** The Health tab shows a forecast this close or closer. */
export const FORECAST_SHOWN_DAYS = 30;

/**
 * About how many days until `points` (each an hour's average percent used, `at` in epoch seconds) reach 100%, from the
 * line fitted to them, measured from `now`; null without enough points, a rising line or a good fit.
 */
export function fullInDays(points: readonly { at: number; avg: number }[], now: number): number | null {
  const recent = points.filter((point) => point.at > now - FORECAST_WINDOW_SECONDS && point.at <= now);
  const n = recent.length;
  if (n < FORECAST_POINTS_MIN) return null;
  // x: days before now (negative), y: percent used.
  const xs = recent.map((point) => (point.at - now) / DAY_SECONDS);
  const ys = recent.map((point) => point.avg);
  const mx = xs.reduce((sum, x) => sum + x, 0) / n;
  const my = ys.reduce((sum, y) => sum + y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx === 0 || syy === 0) return null;
  const slope = sxy / sxx;
  if (!(slope > 0) || (sxy * sxy) / (sxx * syy) < FORECAST_FIT_MIN) return null;
  // Where the line is now (x = 0), and how long it takes from there to 100%.
  const nowPct = my - slope * mx;
  return Math.max(0, Math.round((100 - nowPct) / slope));
}

/** Each mount's forecast from the store's hourly rollups, where one is good enough. `now` in epoch seconds. */
export function diskForecasts(
  store: Pick<SamplesStore, 'rolled'>,
  now: number,
): { mount: string; days: number }[] {
  const hours = store.rolled('1h', 'disk.used', now - FORECAST_WINDOW_SECONDS, now + 1);
  return [...hours].flatMap(([mount, points]) => {
    const days = fullInDays(points, now);
    return days === null ? [] : [{ mount, days }];
  });
}
