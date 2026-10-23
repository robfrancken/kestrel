import { brand } from '@suite/brand';
import {
  DEPLOY_DOMAIN_PATTERN,
  DeployPathSchema,
  suiteError,
  type DeploySite,
  type DeployUnsafeValueData,
  type Server,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';

import { refusal } from '#core/applets/deploy/refusals';
import type { AreaModule, LinkedEnvironment, PlannedFile, PlannedOperation } from '../area';
import { parseManaged } from '../header';
import type { LiveFile } from '../read';
import { checked, fillTemplate, managedName, UNIX_NAME, unsafeValue } from '../templates';

// A site (deploy Phase 2 plan §3.4, DEPLOY-24): the project file's `site` as an nginx file and a PHP-FPM pool, both
// root's files at managed paths. nginx serves `current/public` and passes PHP to the site's own pool through
// `$realpath_root`, so a switch needs no reload; the pool runs as the app's user, the deploy path's owner, and opens no
// log of its own (its master runs as root). The ACME folder is ready for TLS (PR 11), whose certificate brings the TLS
// block. Every value is checked against nginx's and PHP-FPM's formats (§4.2): a domain or a path with a space, a
// quote, `;`, a brace or a newline is refused, naming the field and never the value. Apply validates both, then reloads
// the pool before nginx; remove takes the link out first, so nginx never names a file that's gone.

type SiteRequest = Extract<ServerChangeRequest, { area: 'site' }>;

const exe = brand.executableName;
const NGINX_SITE = loadTemplate('nginx-site.conf');
const FPM_POOL = loadTemplate('fpm-pool.conf');

function loadTemplate(name: 'nginx-site.conf' | 'fpm-pool.conf'): string {
  // Bundled as text through Vite's `?raw`, like the job's apply.sh.
  const files = import.meta.glob<string>('../templates/*.conf', {
    eager: true,
    query: '?raw',
    import: 'default',
  });
  const text = files[`../templates/${name}`];
  if (text === undefined) throw new Error(`templates/${name} is missing from the bundle`);
  return text;
}

/** A path nginx and PHP-FPM read as one word (§4.2). */
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;
const BODY_SIZE = /^[1-9][0-9]{0,3}[km]$/;
const PHP_VERSION = /^\d{1,2}\.\d{1,2}$/;
const MANAGED_NAME = /^[A-Za-z0-9_-]{1,120}$/;

/** The deploy path, checked: absolute and plain, as the contract says, and one word in either file. */
function deployPath(path: string): string {
  if (!DeployPathSchema.safeParse(path).success || !PLAIN_PATH.test(path)) throw unsafeValue('path');
  return path;
}

/** What a site's files are called (§3.4): `<exe>-<slug>` in nginx's folders, PHP-FPM's and its socket. */
export function siteNames(path: string) {
  const name = checked('path', managedName(deployPath(path)), MANAGED_NAME);
  return {
    name,
    available: `/etc/nginx/sites-available/${name}.conf`,
    enabled: `/etc/nginx/sites-enabled/${name}.conf`,
    // Each version's master binds its own socket: one finding another listening on its path exits (review of #290).
    socket: (php: string) => `/run/php/${name}-${php}.sock`,
    pool: (php: string) => `/etc/php/${php}/fpm/pool.d/${name}.conf`,
  };
}

export interface SiteValues {
  path: string;
  site: DeploySite;
  php: string;
  appUser: string;
  /** The TLS block, for the certificate TLS issued as `<exe>-<slug>` (PR 11). */
  tls: boolean;
}

/**
 * INVALID_INPUT `unsafeValue` naming `field`, saying why the value can't go on this Server: it is taken, or a user the
 * app must never run as. (A reason of their own would need a contract change.)
 */
const refusedValue = (field: string, message: string, hint: string) =>
  suiteError('INVALID_INPUT', message, {
    hint,
    data: { reason: 'unsafeValue', field } satisfies DeployUnsafeValueData,
  });

/** Users a pool must never run as, besides root: nginx's own (it reaches every site's socket), and nobody. */
const SHARED_USERS: ReadonlySet<string> = new Set(['www-data', 'nobody']);

const rootFile = (path: string, body: string | null): PlannedFile => ({
  kind: 'file',
  path,
  owner: 'root',
  group: 'root',
  mode: '0644',
  body,
});

/** The site's nginx file and its pool, every value checked against its file's format (§4.2). */
export function renderSite({ path, site, php, appUser, tls }: SiteValues): PlannedFile[] {
  const names = siteNames(path);
  if (site.domains.length === 0) throw unsafeValue('site.domains');
  const version = checked('site.php', php, PHP_VERSION);
  const user = checked('appUser', appUser, UNIX_NAME);
  if (SHARED_USERS.has(user))
    throw refusedValue(
      'appUser',
      `The app can’t run as ${user}: a pool run by a shared user could reach every site’s socket`,
      'Give the deploy path to the app’s own user (chown -R), then try again.',
    );
  const values = {
    exe,
    name: names.name,
    domains: site.domains
      .map((domain, n) => checked(`site.domains.${n}`, domain, DEPLOY_DOMAIN_PATTERN))
      .join(' '),
    root: `${path}/current/public`,
    socket: names.socket(version),
    clientMaxBodySize: checked('site.clientMaxBodySize', site.clientMaxBodySize, BODY_SIZE),
    user,
  };
  return [
    rootFile(names.available, fillTemplate(NGINX_SITE, values, { tls })),
    rootFile(names.pool(version), fillTemplate(FPM_POOL, values)),
  ];
}

const toolMissing = (message: string, hint: string) => refusal('INVALID_INPUT', 'toolMissing', message, hint);

/** The site's PHP version: its own, else the recipe's, else the Server's CLI default. */
function phpOf(environment: LinkedEnvironment, probe: ServerProbe, server: Server): string {
  const own = environment.settings.site?.php;
  if (own !== undefined) return checked('site.php', own, PHP_VERSION);
  const recipe = environment.section.recipe.php;
  if (recipe !== undefined && recipe !== null) return checked('recipe.php', recipe, PHP_VERSION);
  const cli = probe.php.find((p) => p.cliDefault)?.version;
  if (cli === undefined)
    throw toolMissing(
      `PHP isn’t installed on ${server.name}`,
      'Install a PHP version on the Server page first.',
    );
  return checked('site.php', cli, PHP_VERSION);
}

function environmentOf(environment: LinkedEnvironment | null): LinkedEnvironment {
  if (environment === null) throw new Error('A site change names a Project environment');
  return environment;
}

const noSite = (environment: LinkedEnvironment, what: string) =>
  refusal('INVALID_INPUT', 'noSite', `${environment.project.name} · ${environment.environment.name} ${what}`);

/** The environment's `site`; `noSite` without one. */
function siteOf(environment: LinkedEnvironment): DeploySite {
  const { site } = environment.settings;
  if (site === undefined) throw noSite(environment, 'has no site in its project file');
  return site;
}

/** The Project environment a live managed file's header names; null without a header. */
function claimOf(file: LiveFile | undefined): { project: string; environmentKey: string } | null {
  return file?.kind === 'file' ? (parseManaged(file.text)?.label ?? null) : null;
}

const isOurs = (
  claim: { project: string; environmentKey: string },
  environment: LinkedEnvironment,
): boolean =>
  claim.project === environment.project.name && claim.environmentKey === environment.environment.key;

/** The domains a site file serves, from its `server_name` lines. */
function servedDomains(text: string): Set<string> {
  const served = new Set<string>();
  for (const [, names = ''] of text.matchAll(/^\s*server_name\s+([^;]*);/gm))
    for (const domain of names.split(/\s+/)) if (domain !== '') served.add(domain);
  return served;
}

/**
 * Refuses a site another Project environment holds (review of #290): two deploy paths can slug to one name, whose live
 * file's header then names the other, and two sites can serve one domain. Domains are checked when given (apply).
 */
function refuseClaimed(
  environment: LinkedEnvironment,
  names: ReturnType<typeof siteNames>,
  live: ReadonlyMap<string, LiveFile>,
  domains: readonly string[] | null,
): void {
  const claim = claimOf(live.get(names.available));
  if (claim !== null && !isOurs(claim, environment))
    throw refusedValue(
      'path',
      `${names.available} is ${claim.project} · ${claim.environmentKey}’s site`,
      'Give this environment another deploy path, or remove that site first.',
    );
  if (domains === null) return;
  for (const [path, file] of live) {
    if (path === names.available || file.kind !== 'file' || !path.startsWith('/etc/nginx/sites-available/'))
      continue;
    const served = servedDomains(parseManaged(file.text)?.body ?? file.text);
    const taken = domains.findIndex((domain) => served.has(domain));
    if (taken !== -1)
      throw refusedValue(
        `site.domains.${taken}`,
        `site.domains.${taken} is served by another site on this Server (${path})`,
        'Remove that domain from the other site first.',
      );
  }
}

/** Whether the live site file is the one TLS issued: its body names this site's certificate. */
const secured = (file: LiveFile | undefined, name: string): boolean =>
  file?.kind === 'file' &&
  (parseManaged(file.text)?.body.includes(`ssl_certificate /etc/letsencrypt/live/${name}/fullchain.pem;`) ??
    false);

/** The PHP versions with this site's pool on the Server, any of them. */
function poolVersions(live: ReadonlyMap<string, LiveFile>, name: string): string[] {
  const versions: string[] = [];
  for (const [path, file] of live) {
    const version = path.split('/')[3] ?? '';
    if (
      file.kind !== 'absent' &&
      PHP_VERSION.test(version) &&
      path === `/etc/php/${version}/fpm/pool.d/${name}.conf`
    )
      versions.push(version);
  }
  return versions.sort();
}

const command = (why: 'other' | 'link' | 'validate' | 'reload', ...argv: string[]): PlannedOperation => ({
  kind: 'command',
  argv,
  why,
});

/**
 * nginx's and each pool's checks; then the site's pool before nginx moves onto its socket, and the pools it left after
 * nginx stopped sending to them, so nginx never points at a socket with no pool behind it. A revert replays the same
 * list over the restored files, which is the same move the other way.
 */
function checksAndReloads(current: string | null, left: readonly string[]): PlannedOperation[] {
  const reload = (v: string) => command('reload', 'systemctl', 'reload', `php${v}-fpm`);
  return [
    command('validate', 'nginx', '-t'),
    ...[...(current === null ? [] : [current]), ...left].map((v) => command('validate', `php-fpm${v}`, '-t')),
    ...(current === null ? [] : [reload(current)]),
    command('reload', 'systemctl', 'reload', 'nginx'),
    ...left.map(reload),
  ];
}

export const site: AreaModule<SiteRequest> = {
  reads(request, linked) {
    const environment = environmentOf(linked);
    if (request.action === 'apply') siteOf(environment);
    // Every managed file: the site's pool may be under another PHP version, and another site may serve its domains.
    // Only apply writes a pool that runs as the app's user.
    return {
      paths: [siteNames(environment.settings.path).available],
      appUser: request.action === 'apply',
      managed: true,
    };
  },

  plan({ request, server, probe, environment: linked, appUser, live }) {
    const environment = environmentOf(linked);
    const { path } = environment.settings;
    const names = siteNames(path);
    if (probe.tools.nginx === null)
      throw toolMissing(
        `nginx isn’t installed on ${server.name}`,
        'Install nginx on the Server, then try again.',
      );
    // A version whose PHP-FPM isn't running keeps its files, but has nothing to check or reload.
    const running = (v: string) => probe.php.some((p) => p.version === v && p.fpm === 'active');
    const pools = poolVersions(live, names.name);
    if (request.action === 'remove') {
      refuseClaimed(environment, names, live, null);
      // With `site` gone from the project file, only a site file whose header names this environment comes off.
      const claim = claimOf(live.get(names.available));
      if (environment.settings.site === undefined && (claim === null || !isOurs(claim, environment)))
        throw noSite(environment, `has no site on ${server.name}`);
      return {
        riskClass: 'destructive',
        operations: [
          command('link', 'rm', '-f', '--', names.enabled),
          rootFile(names.available, null),
          ...pools.map((v) => rootFile(names.pool(v), null)),
          ...checksAndReloads(null, pools.filter(running)),
        ],
      };
    }
    const settings = siteOf(environment);
    const php = phpOf(environment, probe, server);
    const fpm = probe.php.find((p) => p.version === php)?.fpm ?? 'missing';
    if (fpm === 'missing')
      throw toolMissing(
        `PHP ${php}’s PHP-FPM isn’t installed on ${server.name}`,
        `Install PHP ${php} on the Server page first.`,
      );
    if (fpm !== 'active')
      throw toolMissing(
        `php${php}-fpm is installed but not running on ${server.name}`,
        `Start it (systemctl start php${php}-fpm), or install PHP ${php} again on the Server page.`,
      );
    if (appUser === null) throw new Error('A site runs as the app’s user');
    const old = pools.filter((v) => v !== php);
    const files = renderSite({
      path,
      site: settings,
      php,
      appUser,
      tls: settings.tls === 'letsencrypt' && secured(live.get(names.available), names.name),
    });
    refuseClaimed(environment, names, live, settings.domains);
    return {
      riskClass: 'write',
      operations: [
        command('other', 'install', '-d', '-m', '0755', `/var/lib/${exe}`, `/var/lib/${exe}/acme`),
        ...files,
        ...old.map((v) => rootFile(names.pool(v), null)),
        command('link', 'ln', '-sfn', '--', names.available, names.enabled),
        ...checksAndReloads(php, old.filter(running)),
      ],
    };
  },

  expected({ server, probe, environment, appUser }) {
    const { site: settings } = environment.settings;
    if (settings === undefined) return [];
    // Whether a certificate is in place isn't known here: the TLS area (PR 11) says so.
    return renderSite({
      path: environment.settings.path,
      site: settings,
      php: phpOf(environment, probe, server),
      appUser,
      tls: false,
    });
  },
};
