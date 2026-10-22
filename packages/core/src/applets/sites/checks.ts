import type { Site, SiteCheck, SiteProblem } from '@suite/contracts';

import { nodeSatisfies } from '#core/runtimes';
import type { SiteFacts } from './detect';

// Local sites design SITES-6 (plan §2 item 2): the site's checks, one row per check in SITE_CHECK_IDS order, `port`
// once per port-taking process. They read files and the runtimes, and probe loopback ports only: a database on another
// host is never reached from here.

export interface CheckProbes {
  /** Whether something accepts connections on this loopback host and port. */
  answers(host: string, port: number): Promise<boolean>;
  /** Whether nothing holds the loopback port. */
  free(port: number): Promise<boolean>;
}

const row = (
  id: SiteCheck['id'],
  state: SiteCheck['state'],
  problem: SiteProblem | null = null,
  values: SiteCheck['values'] = {},
  process: string | null = null,
): SiteCheck => ({ id, process, state, problem, values, action: null });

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

export async function siteChecks(site: Site, facts: SiteFacts, probes: CheckProbes): Promise<SiteCheck[]> {
  const usesNode = site.node !== null;
  const checks = [
    site.missing
      ? row('folder', 'problem', 'folderMissing')
      : row('folder', 'ok', null, { path: site.rootPath }),
    phpCheck(site, facts),
    nodeCheck(site, facts),
    site.kind === 'laravel'
      ? row('vendor', facts.vendor ? 'ok' : 'problem', facts.vendor ? null : 'vendorMissing')
      : row('vendor', facts.vendor ? 'ok' : 'skipped'),
    !usesNode
      ? row('nodeModules', 'skipped')
      : row(
          'nodeModules',
          facts.nodeModules ? 'ok' : 'problem',
          facts.nodeModules ? null : 'nodeModulesMissing',
        ),
    facts.env === 'present'
      ? row('env', 'ok')
      : site.kind === 'laravel'
        ? row('env', 'problem', 'envMissing', { example: facts.env === 'exampleOnly' ? 1 : 0 })
        : row('env', 'skipped'),
    facts.appUrl === null
      ? row('appUrl', 'skipped')
      : site.url !== null && facts.appUrl !== site.url
        ? row('appUrl', 'warning', null, { appUrl: facts.appUrl, url: site.url })
        : row('appUrl', 'ok', null, { appUrl: facts.appUrl }),
  ];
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
  // The health ladder's order (§10.4, 2.28.0): the ports, then the database.
  checks.push(await databaseCheck(facts, probes));
  return checks;
}
