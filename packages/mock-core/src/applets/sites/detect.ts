import type {
  NodeRuntime,
  PackageManager,
  PhpRuntime,
  SiteDetection,
  SiteKind,
  SiteProblem,
  SiteProcess,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { DEFAULT_PHP, FAKE_NODE, FAKE_SITE_FOLDERS, SITES_PHP, type FakeSiteFolder } from './fixtures';
import { phase3Of } from './phase3-state';

// sites.detect and sites.runtimes in the mock (local sites design §3.1, §6): the fake folders and runtimes, the same
// process lists the core builds, and a small constraint check standing in for the core's Composer matcher.

/** The fake folder at `rootPath`, or null for an empty (unknown) folder. */
export function siteFolder(rootPath: string): FakeSiteFolder | null {
  return FAKE_SITE_FOLDERS[rootPath.replace(/[\\/]+$/, '')] ?? null;
}

export function phpRuntimes(mock: MockState): PhpRuntime[] {
  const host =
    mock.scenario.name === 'errors' || mock.scenario.sitesPhp === 'none'
      ? []
      : [...(mock.scenario.sites ? SITES_PHP : DEFAULT_PHP)];
  // The managed PHPs installed through the runtimes panel, before the host's own, as the core lists them (hunt 7): the
  // pick's version sort keeps that order, so a tie goes to the managed one.
  const managed: PhpRuntime[] = [...phase3Of(mock).installed.values()]
    .filter((runtime) => runtime.kind === 'php')
    .map((runtime) => ({
      binary: `/mock/runtimes/php/${runtime.version}/bin/php`,
      version: runtime.version,
      source: 'managed',
      wrapper: null,
      usable: true,
    }));
  return structuredClone([...managed, ...host]);
}

export const nodeRuntimes = (): NodeRuntime[] => structuredClone([...FAKE_NODE]);

const majorMinor = (version: string): number => {
  const [major = 0, minor = 0] = version.split('.').map(Number);
  return major * 100 + minor;
};

/** The mock's stand-in for the Composer matcher: `^X.Y`, `~X.Y`, `>=X.Y` and `X.Y`, joined by `||`. */
export function satisfies(version: string, constraint: string | null): boolean {
  if (constraint === null || constraint.trim() === '') return true;
  const have = majorMinor(version);
  return constraint.split('||').some((part) => {
    const match = /^\s*(\^|~|>=)?\s*v?(\d+)(?:\.(\d+))?/.exec(part);
    if (!match) return true;
    const want = Number(match[2]) * 100 + Number(match[3] ?? 0);
    if (match[1] === '>=') return have >= want;
    if (match[1] === '^') return have >= want && Math.floor(have / 100) === Math.floor(want / 100);
    return have === want || (match[3] === undefined && Math.floor(have / 100) === Number(match[2]));
  });
}

/** The PHP a site uses: the setting's binary, else the highest usable runtime that satisfies the constraint. */
export function pickPhp(
  runtimes: readonly PhpRuntime[],
  setting: string,
  constraint: string | null,
): { runtime: PhpRuntime | null; problem: SiteProblem | null } {
  if (setting !== '') {
    const chosen = runtimes.find((runtime) => runtime.binary === setting) ?? null;
    if (!chosen) return { runtime: null, problem: 'phpNotFound' };
    return { runtime: chosen, problem: chosen.usable ? null : 'phpWrapper' };
  }
  const usable = runtimes.filter((runtime) => runtime.usable);
  if (usable.length === 0)
    return { runtime: null, problem: runtimes.length > 0 ? 'phpWrapper' : 'phpNotFound' };
  const byVersion = [...usable].sort((a, b) => majorMinor(b.version) - majorMinor(a.version));
  const match = byVersion.find((runtime) => satisfies(runtime.version, constraint));
  return match
    ? { runtime: match, problem: null }
    : { runtime: byVersion[0] ?? null, problem: 'phpMismatch' };
}

const PORT_ARGS_AFTER_DASHES: Readonly<Record<PackageManager, boolean>> = {
  npm: true,
  pnpm: false,
  yarn: false,
  bun: false,
};

/**
 * The detected processes of §3.1, with `{php}` and `{pm}` filled and `{port}` left for start. `nextPort` hands out
 * each port-taking process's preferred port.
 */
export function detectedProcesses(
  folder: FakeSiteFolder | null,
  php: string,
  nextPort: () => number,
): SiteProcess[] {
  if (!folder) return [];
  const proc = (key: string, argv: string[], enabled: boolean, port: boolean): SiteProcess => ({
    key,
    argv,
    enabled,
    preferredPort: port ? nextPort() : null,
    origin: 'detected',
    readiness: port ? 'port' : 'spawned',
  });
  const pm = folder.packageManager ?? 'npm';
  if (folder.kind === 'node') return [proc('dev', [pm, 'run', 'dev'], true, true)];
  if (folder.kind === 'php')
    return [proc('web', [php, '-S', '127.0.0.1:{port}', '-t', folder.docroot ?? '.'], true, true)];
  const list = [
    proc(
      'web',
      [php, 'artisan', 'serve', '--host=127.0.0.1', '--port={port}', '--no-interaction'],
      true,
      true,
    ),
  ];
  if (folder.vite) {
    const dashes = PORT_ARGS_AFTER_DASHES[pm] ? ['--'] : [];
    list.push(proc('vite', [pm, 'run', 'dev', ...dashes, '--port', '{port}', '--strictPort'], true, true));
  }
  list.push(proc('queue', [php, 'artisan', 'queue:listen', '--tries=1'], folder.queue, false));
  list.push(proc('schedule', [php, 'artisan', 'schedule:work'], false, false));
  return list;
}

/** sites.detect on a fake folder: files only, never a username or password from .env. */
export function detect(mock: MockState, rootPath: string, nextPort: () => number): SiteDetection {
  const folder = siteFolder(rootPath);
  const { runtime } = pickPhp(phpRuntimes(mock), '', folder?.phpConstraint ?? null);
  const kind: SiteKind = folder?.kind ?? 'unknown';
  return {
    kind,
    docroot: folder?.docroot ?? null,
    laravel: kind === 'laravel',
    phpConstraint: folder?.phpConstraint ?? null,
    nodeConstraint: folder?.nodeConstraint ?? null,
    packageManager: folder?.packageManager ?? null,
    devScript: folder?.devScript ?? null,
    vite: folder?.vite ?? false,
    vendor: folder?.vendor ?? false,
    nodeModules: folder?.nodeModules ?? false,
    env: folder?.env ?? 'missing',
    database: folder?.database ? { ...folder.database } : null,
    processes: detectedProcesses(folder, runtime?.binary ?? 'php', nextPort),
    managers: structuredClone(folder?.managers ?? []),
  };
}
