import type { EnvironmentTag, ProcessState, Site, SiteState } from '@suite/contracts';

// What the manager shows for a site, as plain functions of the site (local sites design §11.1–§11.2), so the views
// stay thin and the rules are unit-tested.

export type Tone = 'success' | 'warning' | 'neutral' | 'danger';

/** The state pill's tone (§11.1): green running, red crashed, neutral stopped, amber on the way or part-running. */
export function stateTone(state: SiteState): Tone {
  switch (state) {
    case 'running':
      return 'success';
    case 'crashed':
      return 'danger';
    case 'stopped':
      return 'neutral';
    default:
      return 'warning';
  }
}

/** A spinner sits beside the pill only while something starts (§11.1: no pulsing). */
export const isStarting = (state: SiteState): boolean => state === 'starting' || state === 'restarting';

/**
 * The header's one primary button (§11.1): Start site when nothing serves, Open in browser once the site has a URL,
 * none while it is on its way up or down.
 */
export function primaryAction(site: Site): 'start' | 'open' | null {
  const { state } = site.runtime;
  if (state === 'stopped' || state === 'crashed') return 'start';
  if (state === 'running' || state === 'partial')
    return site.url !== null ? 'open' : state === 'partial' ? 'start' : null;
  return null;
}

/** Whether anything of the site runs, or is on its way (Stop applies). */
export const isActive = (state: SiteState): boolean => state !== 'stopped' && state !== 'crashed';

/** The program the core fills `{php}` with: the site's PHP binary, or `php` while it has none. */
const phpBinary = (site: Pick<Site, 'php'>): string => site.php.runtime?.binary ?? 'php';

/**
 * Whether a process runs the site's PHP while the site has none it can run (the hunt of 2026-11-18): its program is the
 * site's PHP binary, or `php` while there is none, as the core fills `{php}`. Its Start and Restart can't work then.
 */
export function waitsForPhp(site: Pick<Site, 'kind' | 'php'>, argv: readonly string[]): boolean {
  if (site.kind !== 'laravel' && site.kind !== 'php') return false;
  return !(site.php.runtime?.usable ?? false) && argv[0] === phpBinary(site);
}

/**
 * A detected process's argv with `php`, the PHP picked in Add a site, as its program where the core filled in another:
 * the Automatic PHP (one of `phps`, which it picks from) or `php` while there is none (hunt 7 S2). '' is Automatic.
 */
export function withPhp(argv: readonly string[], php: string, phps: readonly string[]): readonly string[] {
  const [program, ...rest] = argv;
  if (php === '' || program === undefined || (program !== 'php' && !phps.includes(program))) return argv;
  return [php, ...rest];
}

/** A path into the site's Composer packages: Laravel's `artisan`, which loads `vendor/autoload.php`, or `vendor/bin/…`. */
function packagePath(word: string | undefined): boolean {
  const path = (word ?? '').replaceAll('\\', '/').replace(/^\.\//, '');
  return path === 'artisan' || path.startsWith('vendor/bin/');
}

/**
 * Whether a process runs the site's Composer packages (the `sites` scenario's api, 2026-11-18): its program is `artisan`
 * or a `vendor/bin/` one, or PHP runs one (the site's PHP binary, or `php` from the PATH). It can't start without them.
 */
export function needsPackages(site: Pick<Site, 'php'>, argv: readonly string[]): boolean {
  const [program, script] = argv;
  return packagePath(program) || ((program === phpBinary(site) || program === 'php') && packagePath(script));
}

/** The buttons of one process's row in the Overview; a crashed process shows its last lines with Restart (§11.1). */
export function processActions(state: ProcessState): ('start' | 'restart' | 'stop')[] {
  switch (state) {
    case 'stopped':
      return ['start'];
    case 'crashed':
      return ['restart'];
    case 'running':
      return ['restart', 'stop'];
    case 'starting':
    case 'restarting':
      return ['stop'];
    default:
      return [];
  }
}

/**
 * The site shown when the window hasn't picked one: the active Project's first site; none when that Project has no
 * site yet (its empty state offers to add it). Under No project, none: the applet opens on its list of sites (UI design
 * pass principle 3, board OutSites v2).
 */
export function defaultSiteId(sites: readonly Site[], projectId: string | null): string | null {
  return projectId === null ? null : (sites.find((site) => site.projectId === projectId)?.id ?? null);
}

/**
 * The site a palette verb acts on (§10.5): the main site linked to the envelope's Project environment (§4.5). A branch
 * site is never linked.
 */
export function linkedSite(
  sites: readonly Site[],
  envelope: { projectId?: string | undefined; environmentKey?: string | undefined },
): Site | null {
  const { projectId, environmentKey } = envelope;
  if (projectId === undefined || environmentKey === undefined) return null;
  return (
    sites.find(
      (site) =>
        site.branch === null && site.projectId === projectId && site.environmentKey === environmentKey,
    ) ?? null
  );
}

/** The processes the detection and the recipes name, which the site page says in words ("The queue worker"). */
const NAMED_PROCESSES: ReadonlySet<string> = new Set([
  'web',
  'vite',
  'queue',
  'schedule',
  'reverb',
  'horizon',
  'dev',
]);

/** A process's name in words, as a locale key; null for a key of the user's own, which shows as it is. */
export const processNameKey = (key: string): string | null =>
  NAMED_PROCESSES.has(key) ? `sites.overview.name.${key}` : null;

/** A process's argv as text (§11.1), with its port in place of `{port}` once it has one. */
export function commandLine(argv: readonly string[], port: number | null): string {
  return argv
    .map((token) => (port === null ? token : token.replaceAll('{port}', String(port))))
    .map((token) => (/\s/.test(token) ? `"${token}"` : token))
    .join(' ');
}

/** How long a process has been in its state, in the largest whole unit; null when it has no start time. */
export function uptime(
  since: string | null,
  now: number,
): { unit: 'seconds' | 'minutes' | 'hours' | 'days'; n: number } | null {
  if (since === null) return null;
  const seconds = Math.max(0, Math.floor((now - Date.parse(since)) / 1000));
  if (seconds < 60) return { unit: 'seconds', n: seconds };
  if (seconds < 3600) return { unit: 'minutes', n: Math.floor(seconds / 60) };
  if (seconds < 86_400) return { unit: 'hours', n: Math.floor(seconds / 3600) };
  return { unit: 'days', n: Math.floor(seconds / 86_400) };
}

const SITE_TAGS: ReadonlySet<EnvironmentTag> = new Set(['local', 'development', 'testing']);

/** Whether a site may belong to an environment with this tag (§4.5): a laptop site is never staging or production. */
export const hostsSites = (tag: EnvironmentTag): boolean => SITE_TAGS.has(tag);

/** A site's name: 1 to 200 characters once trimmed, as `sites.create` and `sites.update` take it. */
export const validName = (name: string): boolean => {
  const trimmed = name.trim();
  return trimmed.length > 0 && trimmed.length <= 200;
};

/** A preferred port as typed, or null when it isn't a whole number from 1024 to 65,535 (`sites.update`'s range). */
export function validPort(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const port = Number(trimmed);
  return port >= 1024 && port <= 65_535 ? port : null;
}
