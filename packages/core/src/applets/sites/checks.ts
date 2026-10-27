import type { Site, SiteCheck, SiteCheckAction, SiteProblem } from '@suite/contracts';

import { nodeSatisfies, phpSatisfies } from '#core/runtimes';
import type { SiteFacts } from './detect';
import { MIGRATIONS_TIMEOUT_MS, type MigrationsOutcome } from './health/migrations';
import type { TrustProxies } from './health/trust-proxies';
import type { SiteRouter } from './router';

// Local sites design §10.4 (SITES-6, SITES-13): the health ladder, one row per rung in SITE_CHECK_IDS order, `port`
// once per port-taking process. The UI marks the first row that isn't ok or skipped, with its one action. The rows
// read what detection found and probe loopback only: a database on another host is never reached from here, and
// Check migrations' count is whatever the caller found when the user asked for it. Sites Phase 3 plan §3.1.3: when no
// usable runtime here serves the site, the php and node rows offer the manifest's build that does, as the caller
// picked it; `values` names it (`kind`, `install`), and sites.fixCheck installs that same pick.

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
  /** The manifest's newest build that would serve the site and isn't installed (managed.installable), or null. */
  installable: { php: string | null; node: string | null };
  /** Whether Laravel trusts the proxy on 127.0.0.1 (health/trust-proxies.ts); null when it wasn't read. */
  trustProxies?: TrustProxies | null;
}

const row = (
  id: SiteCheck['id'],
  state: SiteCheck['state'],
  problem: SiteProblem | null = null,
  values: SiteCheck['values'] = {},
  process: string | null = null,
  action: SiteCheckAction | null = null,
): SiteCheck => ({ id, process, state, problem, values, action });

/** A managed build as the row's action, when the site has no usable runtime that serves it. */
function install(
  kind: 'php' | 'node',
  version: string | null,
  served: boolean,
): { values: Record<string, string>; action: SiteCheckAction | null } {
  return served || version === null
    ? { values: {}, action: null }
    : { values: { kind, install: version }, action: kind === 'php' ? 'installPhp' : 'installNode' };
}

/**
 * The php rung. Its install is offered only while the site picks its PHP automatically: an install never changes a
 * binary the user picked (review of #331).
 */
export function phpCheck(site: Site, facts: SiteFacts, installable: string | null): SiteCheck {
  if (site.kind !== 'laravel' && site.kind !== 'php') return row('php', 'skipped');
  const { runtime, problem } = site.php;
  const served =
    runtime !== null &&
    runtime.usable &&
    problem === null &&
    phpSatisfies(runtime.version, facts.phpConstraint);
  const offer = install('php', installable, served || site.php.setting !== '');
  if (runtime === null)
    return row(
      'php',
      'problem',
      problem ?? 'phpNotFound',
      { constraint: facts.phpConstraint ?? '', ...offer.values },
      null,
      offer.action,
    );
  const values = {
    version: runtime.version,
    binary: runtime.binary,
    constraint: facts.phpConstraint ?? '',
    ...offer.values,
  };
  if (problem === 'phpWrapper') return row('php', 'problem', problem, values, null, offer.action);
  return row('php', problem === null ? 'ok' : 'warning', problem, values, null, offer.action);
}

/** The node rung: Node has no per-site choice, so its install is offered whenever no Node here serves the site. */
export function nodeCheck(site: Site, facts: SiteFacts, installable: string | null): SiteCheck {
  if (site.node === null) return row('node', 'skipped');
  const { runtime } = site.node;
  const served = runtime !== null && nodeSatisfies(runtime.version, facts.nodeConstraint);
  const offer = install('node', installable, served);
  if (runtime === null) return row('node', 'problem', 'nodeNotFound', offer.values, null, offer.action);
  const values = { version: runtime.version, constraint: facts.nodeConstraint ?? '', ...offer.values };
  // Phase 1 has no per-site Node choice: the closest runs when none matches, and the check says so.
  return row('node', served ? 'ok' : 'warning', null, values, null, offer.action);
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

/**
 * The env rung (Laravel only): with a `.env.example` to copy, prepareEnv makes the `.env` and runs `key:generate` on
 * that new file only (Phase 3 plan §3.6, Q15), so simple mode's Start and the rung's button both leave a usable app.
 */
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
    example ? 'prepareEnv' : null,
  );
}

/**
 * {brand} runs `key:generate` only on a `.env` prepareEnv just created: on the user's own `.env` it would write their
 * file. The text names the command instead.
 */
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

/** The line a Laravel 11 app adds to its withMiddleware block to trust the router and a share's tunnel. */
const TRUST_PROXIES_SNIPPET = "->trustProxies(at: '127.0.0.1')";

/**
 * Laravel only, and only while the site is reached through a proxy: its URL is https (the router's TLS) or a share is
 * on. A configuration that doesn't cover 127.0.0.1 is a warning with the line to add; one {brand} can't read is skipped.
 */
export function trustProxiesRow(
  site: { kind: Site['kind']; url: string | null; share: { state: string } | null },
  outcome: TrustProxies | null,
): SiteCheck {
  const proxied = site.url?.startsWith('https:') === true || site.share?.state === 'on';
  if (site.kind !== 'laravel' || !proxied || outcome === null || outcome === 'unknown')
    return row('trustProxies', 'skipped');
  return outcome === 'ok'
    ? row('trustProxies', 'ok')
    : row('trustProxies', 'warning', 'proxiesNotTrusted', { snippet: TRUST_PROXIES_SNIPPET });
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
    phpCheck(site, facts, inputs.installable.php),
    nodeCheck(site, facts, inputs.installable.node),
    vendorCheck(site, facts),
    nodeModulesCheck(site, facts),
    envCheck(site, facts),
    appKeyCheck(site, facts),
    appUrlCheck(site, facts),
    trustProxiesRow(site, inputs.trustProxies ?? null),
    ...(await portChecks(site, probes)),
    routerCheck(router),
    await localhostNamesCheck(router, probes),
    await databaseCheck(facts, probes),
    migrationsCheck(site, inputs.migrations),
    processesCheck(site),
  ];
}
