import type { Site, SiteCheck, SiteCheckAction, SiteKind } from '@suite/contracts';

// The health ladder's rules (local sites design §10.4) as plain functions: which rungs show, the first one that isn't
// ok (the only one with an action), each rung's sentence, and when Open in browser takes the direct loopback URL.

/** What an empty APP_KEY needs. {brand} never runs it: it writes the user's `.env`. */
export const KEY_GENERATE = 'php artisan key:generate';

export type RungAction = { kind: 'fix'; action: SiteCheckAction } | { kind: 'copy'; text: string };

export const checkTestId = (check: SiteCheck): string =>
  check.process === null ? `sites.health.${check.id}` : `sites.health.${check.id}.${check.process}`;

/**
 * The rungs that apply. Skipped ones are hidden, except a Laravel site's migrations rung, which stays so the user can
 * ask for it (it boots the app, so the core checks it only then).
 */
export const shownChecks = (checks: readonly SiteCheck[], kind: SiteKind): SiteCheck[] =>
  checks.filter((check) => check.state !== 'skipped' || (check.id === 'migrations' && kind === 'laravel'));

/** The first rung that is neither ok nor skipped: the one the ladder marks, with its action. */
export const firstIssue = (checks: readonly SiteCheck[]): SiteCheck | null =>
  checks.find((check) => check.state === 'warning' || check.state === 'problem') ?? null;

/** The footer's count (UI-6, "16 checks pass"): the rungs that ran, and how many of them are ok. */
export function checksPassing(checks: readonly SiteCheck[]): { ok: number; total: number } {
  const ran = checks.filter((check) => check.state !== 'skipped');
  return { ok: ran.filter((check) => check.state === 'ok').length, total: ran.length };
}

export type SiteNotice =
  { kind: 'missing' } | { kind: 'issue'; check: SiteCheck } | { kind: 'hosts'; name: string };

/**
 * The site page's one notice (UI design pass, principle 5), the first that holds: the folder is gone, the ladder's first
 * issue with its fix, or the hosts file lacks the site's name.
 */
export function siteNotice(
  site: Pick<Site, 'missing'>,
  issue: SiteCheck | null,
  missingName: string | null,
): SiteNotice | null {
  if (site.missing) return { kind: 'missing' };
  if (issue !== null) return { kind: 'issue', check: issue };
  return missingName === null ? null : { kind: 'hosts', name: missingName };
}

/** A rung's one action: the core's fix, or the command an empty APP_KEY needs, to copy. */
export function rungAction(check: SiteCheck): RungAction | null {
  if (check.action !== null) return { kind: 'fix', action: check.action };
  if (check.id === 'appKey' && check.state === 'problem') return { kind: 'copy', text: KEY_GENERATE };
  return null;
}

/** A rung's sentence: the problem's own when it names one, else the rung's for its state. */
export function checkText(
  t: (key: string, values: Record<string, unknown>) => string,
  check: SiteCheck,
): string {
  const values = { ...check.values, process: check.process ?? '' };
  if (check.state === 'problem' && check.problem !== null) return t(`sites.problem.${check.problem}`, values);
  const plain = (check.id === 'php' || check.id === 'node') && !check.values['constraint'] ? 'Plain' : '';
  return t(`sites.check.${check.id}.${check.state}${plain}`, values);
}

/** This computer's resolver doesn't send `*.localhost` names to loopback (the localhostNames rung). */
export const localhostFailed = (checks: readonly SiteCheck[]): boolean =>
  checks.some(
    (check) => check.id === 'localhostNames' && (check.state === 'warning' || check.state === 'problem'),
  );

/** The URL Open in browser opens: the `*.localhost` one, or the direct one where `*.localhost` doesn't resolve. */
export const browserUrl = (site: Pick<Site, 'url' | 'directUrl'>, failed: boolean): string | null =>
  failed && site.directUrl !== null ? site.directUrl : site.url;
