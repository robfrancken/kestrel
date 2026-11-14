import { count, decimal, type Framed } from '#core/servers/frame';
import type { SiteAnswer, SiteCheck } from '../seams';

// Site checks' answers (server observability, WP 16.22): mon_sites_end's `site <index> <status> <seconds>`, each for the
// check at that index of those the cycle asked. A status is curl's three digits (000: nothing answered); a time is
// seconds with a fraction. A row that doesn't fit is left out: that check has no answer this cycle.

const SECONDS_MAX = 60;

export function parseSites(framed: Framed, asked: readonly SiteCheck[]): SiteAnswer[] {
  const answers = new Map<number, SiteAnswer>();
  for (const [index, code = '', seconds] of framed.rows('site')) {
    const at = count(index, asked.length - 1);
    const site = at === null ? undefined : asked[at];
    const time = decimal(seconds);
    if (at === null || !site || answers.has(at) || !/^\d{3}$/.test(code) || Number(code) > 599) continue;
    if (time === null || time < 0 || time > SECONDS_MAX) continue;
    answers.set(at, { name: site.name, path: site.path, status: Number(code), ms: Math.round(time * 1000) });
  }
  return [...answers].sort(([a], [b]) => a - b).map(([, answer]) => answer);
}
