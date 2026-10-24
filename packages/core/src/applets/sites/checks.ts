import type { Site, SiteCheck, SiteCheckAction, SiteProblem } from '@suite/contracts';

import { nodeSatisfies } from '#core/runtimes';
import type { SiteFacts } from './detect';
import { MIGRATIONS_TIMEOUT_MS, type MigrationsOutcome } from './health/migrations';
import type { SiteRouter } from './router';

// Local sites design §10.4 (SITES-6, SITES-13): the health ladder, one row per rung in SITE_CHECK_IDS order, `port`
// once per port-taking process. The UI marks the first row that isn't ok or skipped, with its one action. The rows
// read what detection found and probe loopback only: a database on another host is never reached from here, and
// Check migrations' count is whatever the caller found when the user asked for it.

export interface CheckProbes {
  /** Whether something accepts connections on this loopback host and port. */
  answers(host: string, port: number): Promise<boolean>;
  /** Whether nothing holds the loopback port. */
  free(port: number): Promise<boolean>;
  /** Whether this system's resolver sends `*.localhost` to loopback (cached per core). */
  localhostNames(): Promise<boolean>;
}

/** What the ladder reads besides the probes. */
export interface LadderInputs {
  site: Site;
  facts: SiteFacts;
  /** Whether the folder is across WSL's file system boundary; null where there is none. */
  wslPath: boolean | null;
  /** The router's state (§7.2): stopped while no site runs. */
  router: ReturnType<SiteRouter['state']>;
  /** The last Check migrations; null until the user asks. */
  migrations: MigrationsOutcome | null;
}

const row = (
  id: SiteCheck['id'],
  state: SiteCheck['state'],
  problem: SiteProblem | null = null,
  values: SiteCheck['values'] = {},
  process: string | null = null,
  action: SiteCheckAction | null = null,
): SiteCheck => ({ id, process, state, problem, values, action });

function phpCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (site.kind !== 'laravel' && site.kind !== 'php') return row('php', 'skipped');
  const { runtime, problem } = site.php;
  if (runtime === null)
    return row('php', 'problem', problem ?? 'phpNotFound', { constraint: facts.phpConstraint ?? '' });
  const values = { version: runtime.version, binary: runtime.binary, constraint: facts.phpConstraint ?? '' };
  if (problem === 'phpWrapper') return row('php', 'problem', problem, values);
  return row('php', problem === null ? 'ok' : 'warning', problem, values);
}

function nodeCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (site.node === null) return row('node', 'skipped');
  const { runtime } = site.node;
  if (runtime === null) return row('node', 'problem', 'nodeNotFound');
  const values = { version: runtime.version, constraint: facts.nodeConstraint ?? '' };
  // Phase 1 has no per-site Node choice: the closest runs when none matches, and the check says so.
  return row('node', nodeSatisfies(runtime.version, facts.nodeConstraint) ? 'ok' : 'warning', null, values);
}

function vendorCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (site.kind !== 'laravel') return row('vendor', facts.vendor ? 'ok' : 'skipped');
  if (facts.vendor) return row('vendor', 'ok');
  return row('vendor', 'problem', 'vendorMissing', {}, null, 'composerInstall');
}

function nodeModulesCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (site.node === null) return row('nodeModules', 'skipped');
  if (facts.nodeModules) return row('nodeModules', 'ok');
  // The fix is the lockfile's frozen install: without a lockfile there is nothing to install from.
  const action = facts.packageManager === null ? null : 'packagesInstall';
  return row('nodeModules', 'problem', 'nodeModulesMissing', {}, null, action);
}

function envCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (facts.env === 'present') return row('env', 'ok');
  if (site.kind !== 'laravel') return row('env', 'skipped');
  const example = facts.env === 'exampleOnly';
  return row(
    'env',
    'problem',
    'envMissing',
    { example: example ? 1 : 0 },
    null,
    example ? 'copyEnvExample' : null,
  );
}

/** {brand} never runs `key:generate`: it would write the user's .env. The text names the command instead. */
function appKeyCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (site.kind !== 'laravel' || facts.env !== 'present') return row('appKey', 'skipped');
  return facts.appKey ? row('appKey', 'ok') : row('appKey', 'problem', 'appKeyMissing');
}

function appUrlCheck(site: Site, facts: SiteFacts): SiteCheck {
  if (facts.appUrl === null) return row('appUrl', 'skipped');
  if (site.url !== null && facts.appUrl !== site.url)
    return row('appUrl', 'warning', null, { appUrl: facts.appUrl, url: site.url });
  return row('appUrl', 'ok', null, { appUrl: facts.appUrl });
}

async function portChecks(site: Site, probes: CheckProbes): Promise<SiteCheck[]> {
  const checks: SiteCheck[] = [];
  for (const process of site.processes) {
    if (process.preferredPort === null) continue;
    const runtime = site.runtime.processes[process.key];
    if (runtime?.port != null) {
      checks.push(row('port', 'ok', null, { port: runtime.port }, process.key));
      continue;
    }
    const free = await probes.free(process.preferredPort);
    // A busy preferred port moves at start, so it only warns.
    checks.push(
      row(
        'port',
        free ? 'ok' : 'warning',
        free ? null : 'portInUse',
        { port: process.preferredPort },
        process.key,
      ),
    );
  }
  return checks;
}

function routerCheck(router: LadderInputs['router']): SiteCheck {
  switch (router.state) {
    case 'stopped':
      return row('router', 'skipped');
    case 'listening':
      return row('router', 'ok', null, { port: router.port });
    case 'portInUse':
      return row('router', 'problem', 'routerPortInUse', { port: router.port });
    case 'failed':
      return row('router', 'warning', null, { port: router.port });
  }
}

async function localhostNamesCheck(router: LadderInputs['router'], probes: CheckProbes): Promise<SiteCheck> {
  if (router.state !== 'listening') return row('localhostNames', 'skipped');
  return (await probes.localhostNames())
    ? row('localhostNames', 'ok')
    : row('localhostNames', 'warning', 'localhostNotResolved');
}

async function databaseCheck(facts: SiteFacts, probes: CheckProbes): Promise<SiteCheck> {
  const database = facts.database;
  if (database?.host == null || database.port === null) return row('database', 'skipped');
  const values = { driver: database.driver, host: database.host, port: database.port };
  if (!database.loopback) return row('database', 'skipped', null, values);
  return row(
    'database',
    (await probes.answers(database.host, database.port)) ? 'ok' : 'warning',
    null,
    values,
  );
}

function migrationsCheck(site: Site, outcome: MigrationsOutcome | null): SiteCheck {
  if (site.kind !== 'laravel' || outcome === null) return row('migrations', 'skipped');
  if ('timedOut' in outcome)
    return row('migrations', 'warning', null, { timeout: MIGRATIONS_TIMEOUT_MS / 1000 });
  if ('exitCode' in outcome) return row('migrations', 'warning', null, { exitCode: outcome.exitCode });
  return outcome.pending > 0
    ? row('migrations', 'warning', 'migrationsPending', { pending: outcome.pending })
    : row('migrations', 'ok', null, { pending: 0 });
}

function processesCheck(site: Site): SiteCheck {
  if (site.runtime.state === 'stopped') return row('processes', 'skipped');
  const notRunning = site.processes
    .filter((process) => process.enabled && site.runtime.processes[process.key]?.state !== 'running')
    .map((process) => process.key);
  return notRunning.length > 0
    ? row('processes', 'warning', 'notRunning', { keys: notRunning.join(', ') })
    : row('processes', 'ok');
}

export async function siteChecks(inputs: LadderInputs, probes: CheckProbes): Promise<SiteCheck[]> {
  const { site, facts, router } = inputs;
  return [
    site.missing
      ? row('folder', 'problem', 'folderMissing')
      : row('folder', 'ok', null, { path: site.rootPath }),
    inputs.wslPath === null
      ? row('windowsPath', 'skipped')
      : inputs.wslPath
        ? row('windowsPath', 'warning', 'wslPath')
        : row('windowsPath', 'ok'),
    phpCheck(site, facts),
    nodeCheck(site, facts),
    vendorCheck(site, facts),
    nodeModulesCheck(site, facts),
    envCheck(site, facts),
    appKeyCheck(site, facts),
    appUrlCheck(site, facts),
    row('trustProxies', 'skipped'), // WP 13.18 checks it while the URL is https or a share is on
    ...(await portChecks(site, probes)),
    routerCheck(router),
    await localhostNamesCheck(router, probes),
    await databaseCheck(facts, probes),
    migrationsCheck(site, inputs.migrations),
    processesCheck(site),
  ];
}
