import {
  isSuiteError,
  MAX_PARITY_KEYS,
  PARITY_KEY_PATTERN,
  PARITY_PROBLEMS,
  type SiteParity,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type {
  EnvironmentTarget,
  EnvironmentTargetQuery,
  ServerEnvKeys,
} from '#core/servers/environment-targets';
import type { Logger, OriginPort } from '#core/services';
import { envKeys } from './branches/env';

// Parity with the server (local sites design §4.6 workflow 12, Phase 3 plan §3.5, SITES-21): a local site against its
// environment's server. Only key names and whether each is set leave the two `.env` files: the local one is read here
// and each value dropped as its line is read; the server's is read by deploy's reader (environment-targets.ts), which
// sends names only. PHP is the site's runtime against the deploy recipe's line, else the server's CLI default; the
// extensions are `php -m` on each side, the server's through a fixed command. Read-only, so nothing is approved; the
// session is the servers service's, whose host keys are verified. Trouble is a problem in the answer, never a throw.

type ParityParams = EnvironmentTargetQuery & { siteId?: string };
type Problem = SiteParity['problems'][number];
type Side = Map<string, 'set' | 'empty'>;

export interface ParityDeps {
  /** The site asked for, else the Project's main site for the environment; null when there is none. */
  site(params: ParityParams): { id: string; name: string; rootPath: string } | null;
  /** The site's `.env` text, read without following a link; null without one. */
  readEnv(rootPath: string): Promise<string | null>;
  /** The PHP the site runs on, or null. */
  localPhp(site: { id: string }): Promise<{ binary: string; version: string } | null>;
  /** `<binary> -m`'s output (5 s), or null. */
  modules(binary: string): Promise<string | null>;
  /** The servers linked to the environment, by name. */
  servers(query: EnvironmentTargetQuery): Promise<{ id: string; name: string }[]>;
  /** Deploy's target for the environment, or null. */
  target(query: EnvironmentTargetQuery): Promise<EnvironmentTarget | null>;
  open(serverId: string, origin: OriginPort, signal: AbortSignal): Promise<SshSession>;
  /** The server's CLI default PHP line ('8.3'), from the probe, or null. */
  cliPhp(session: SshSession, signal: AbortSignal): Promise<string | null>;
  logger: Logger;
}

/** A PHP line a server command may name. */
const PHP_LINE = /^\d{1,2}\.\d{1,2}$/;
/** The line, only when it is one: anything else is never named in a command or the result (review of #360). */
const phpLine = (php: string | null): string | null => (php !== null && PHP_LINE.test(php) ? php : null);
/** An extension as `php -m` lists it ("Zend OPcache" has a space). */
const MODULE = /^[A-Za-z0-9_ ]{1,64}$/;
const MAX_EXTENSIONS = 200;

/** How far apart two PHP versions are: unknown when either is null, patch only when both name a patch. */
export function phpMatch(local: string | null, server: string | null): SiteParity['php']['match'] {
  const parts = (version: string | null) => /^(\d+)\.(\d+)(?:\.(\d+))?/.exec(version ?? '')?.slice(1);
  const [a, b] = [parts(local), parts(server)];
  if (a === undefined || b === undefined) return 'unknown';
  if (a[0] !== b[0]) return 'major';
  if (a[1] !== b[1]) return 'minor';
  return a[2] !== undefined && b[2] !== undefined && a[2] !== b[2] ? 'patch' : 'same';
}

/** The module names of `php -m`'s output, without its section headings. */
function moduleNames(output: string | null): Set<string> | null {
  if (output === null) return null;
  return new Set(
    output
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => MODULE.test(line)),
  );
}

/** The extensions on one side only, by name. */
function extensionDiff(local: Set<string> | null, server: Set<string> | null): SiteParity['extensions'] {
  if (local === null || server === null) return [];
  return [...new Set([...local, ...server])]
    .filter((name) => local.has(name) !== server.has(name))
    .sort()
    .slice(0, MAX_EXTENSIONS)
    .map((name) => ({ name, local: local.has(name), server: server.has(name) }));
}

/** Each key of both sides, sorted by name; a side not read is 'unknown', a file that isn't there 'missing'. */
function envRows(local: Side, server: Side | null): { env: SiteParity['env']; truncated: boolean } {
  const names = [...new Set([...local.keys(), ...(server?.keys() ?? [])])].sort();
  const env = names.slice(0, MAX_PARITY_KEYS).map((key) => ({
    key,
    local: local.get(key) ?? ('missing' as const),
    server: server === null ? ('unknown' as const) : (server.get(key) ?? ('missing' as const)),
  }));
  return { env, truncated: names.length > MAX_PARITY_KEYS };
}

const sideOf = (keys: readonly { name: string; empty: boolean }[]): Side =>
  new Map(
    keys
      .filter(({ name }) => PARITY_KEY_PATTERN.test(name))
      .map(({ name, empty }) => [name, empty ? 'empty' : 'set']),
  );

export interface ParityService {
  compare(params: ParityParams, origin: OriginPort, signal: AbortSignal): Promise<SiteParity>;
}

/** What one side of the server read: null for each part it couldn't. */
interface ServerSide {
  keys: ServerEnvKeys | null;
  php: string | null;
  modules: Set<string> | null;
}

export function siteParity(deps: ParityDeps): ParityService {
  async function localSide(site: { id: string; rootPath: string } | null) {
    if (site === null) return { env: null, php: null, modules: null };
    const [text, php] = await Promise.all([deps.readEnv(site.rootPath), deps.localPhp(site)]);
    const keys = text === null ? null : envKeys(text);
    const env = keys === null ? null : sideOf(keys.map(({ key, empty }) => ({ name: key, empty })));
    return {
      env,
      php: php?.version ?? null,
      modules: php === null ? null : moduleNames(await deps.modules(php.binary)),
    };
  }

  /** The server's `.env` keys, PHP and modules; null for each part it couldn't read. */
  async function serverSide(
    serverId: string,
    target: EnvironmentTarget | null,
    origin: OriginPort,
    signal: AbortSignal,
  ): Promise<ServerSide> {
    const session = await deps.open(serverId, origin, signal);
    try {
      // A failed key read leaves the keys unknown; PHP and the extensions are still compared (review of #360).
      const keys =
        target === null
          ? null
          : await target.envKeys(session, signal).catch((error: unknown) => {
              if (signal.aborted) throw error;
              return null;
            });
      const php = phpLine(target?.php ?? (await deps.cliPhp(session, signal)));
      // Fixed text: a PHP line only when it is one.
      const command = php !== null ? `/usr/bin/php${php} -m` : 'php -m';
      const result = await session.exec(command, { signal });
      return { keys, php, modules: result.code === 0 ? moduleNames(result.stdout) : null };
    } finally {
      await session.close().catch(() => undefined);
    }
  }

  return {
    async compare(params, origin, signal) {
      const query = { projectId: params.projectId, environmentKey: params.environmentKey };
      const problems = new Set<Problem>();
      const site = deps.site(params);
      if (site === null) problems.add('noLocalSite');
      const local = await localSide(site);

      const servers = await deps.servers(query);
      const resolved = servers.length === 0 ? null : await deps.target(query).catch(() => null);
      // A target whose server the environment doesn't link is none: nothing is read over another server's session.
      const target = servers.some((each) => each.id === resolved?.serverId) ? resolved : null;
      const server = servers.find((each) => each.id === target?.serverId) ?? servers[0] ?? null;
      if (server === null) problems.add('noServer');
      else if (target === null) problems.add('noDeployRecipe');

      let remote: ServerSide = { keys: null, php: phpLine(target?.php ?? null), modules: null };
      if (server !== null)
        try {
          remote = await serverSide(server.id, target, origin, signal);
        } catch (error) {
          if (signal.aborted) throw error;
          // Only the code: an SSH message can name the host, never a value, but nothing more is needed.
          deps.logger.warn('Comparing a site with its server failed', {
            code: isSuiteError(error) ? error.code : undefined,
          });
          problems.add('serverUnreachable');
        }

      const serverEnv =
        remote.keys === null ? null : remote.keys.exists ? sideOf(remote.keys.keys) : sideOf([]);
      const { env, truncated } = envRows(local.env ?? sideOf([]), serverEnv);
      return {
        site: site === null ? null : { id: site.id, name: site.name },
        server: server === null ? null : { id: server.id, name: server.name },
        env,
        localEnv: local.env === null ? 'missing' : 'present',
        serverEnv: remote.keys === null ? 'unknown' : remote.keys.exists ? 'present' : 'missing',
        truncated: truncated || remote.keys?.truncated === true,
        php: { local: local.php, server: remote.php, match: phpMatch(local.php, remote.php) },
        extensions: extensionDiff(local.modules, remote.modules),
        problems: PARITY_PROBLEMS.filter((problem) => problems.has(problem)),
      };
    },
  };
}
