import {
  MONITOR_LOG_SOURCES_MAX,
  MONITOR_WATCHER_SITES_MAX,
  type MonitorLogKind,
  type MonitorLogSourceReason,
} from '@suite/contracts';

import { unquote } from '#core/servers/probe';
import type { ServerApp } from '#core/servers/server-apps';
import { withoutHashComment } from '#core/util/lines';
import type { DiscoveryRead } from '../seams';
import type { Framed } from '#core/servers/frame';
import { KERNEL_LOCATOR } from './plan';
import { unitsOf } from './services';
import type { DiscoveredApp, DiscoveredFile, DiscoveredSite, Discovery, LoginRead } from './types';
import { KNOWN_UNITS } from './script';
import { CONTAINER_PATTERN, HOST_PATTERN, isPlainPath, MONITOR_ROOT_LOGS } from './values';

// Discovery (monitor applet design §4.4 "Discovery"): nginx's sites (each server block's names, root, logs and
// TLS), PHP-FPM's versions and logs, the databases', Redis's, auth's and Supervisor's logs, and the apps: the
// server-apps seam's first, then any nginx root ending in /public whose folder holds `artisan`. Each log file comes
// with whether it is there and whether the login can read it; a path nginx names that fails the pattern is listed as
// unusual and never read. As DiscoveryRead, each becomes a source the service keeps: readable as the login, root's
// when the shared safe-read check passed, or unavailable with the reason; the known units' journals and the kernel's;
// Docker's containers when root can read them.

const FILES_MAX = 200;

export interface ServerBlock {
  names: string[];
  roots: string[];
  accessLogs: string[];
  errorLogs: string[];
  tls: boolean;
  /** The ports it listens on, each with whether that `listen` is TLS (server observability: site checks). */
  listens: { port: number; tls: boolean }[];
  /** The hardening read's (§4.8): `ssl_certificate`'s files, `ssl_protocols` when the block sets it, its includes. */
  certificates: string[];
  sslProtocols: string[] | null;
  includes: string[];
}

/**
 * nginx's directives (comments gone, words split on whitespace, `{`, `}` and `;`), each with the server block it is
 * in, or null outside one; the server blocks.
 */
function walkNginx(text: string, visit: (words: string[], block: ServerBlock | null) => void): ServerBlock[] {
  const tokens = text
    .split('\n')
    .map(withoutHashComment)
    .join('\n')
    .split(/(\{|\}|;)|\s+/)
    .filter((token): token is string => token !== undefined && token !== '');
  const blocks: ServerBlock[] = [];
  let depth = 0;
  let serverDepth = -1;
  let block: ServerBlock | null = null;
  let words: string[] = [];
  for (const token of tokens) {
    if (token === '{') {
      if (words[0] === 'server' && serverDepth === -1) {
        serverDepth = depth;
        block = {
          names: [],
          roots: [],
          accessLogs: [],
          errorLogs: [],
          tls: false,
          listens: [],
          certificates: [],
          sslProtocols: null,
          includes: [],
        };
      }
      depth++;
      words = [];
    } else if (token === '}') {
      depth--;
      if (depth === serverDepth && block) {
        blocks.push(block);
        block = null;
        serverDepth = -1;
      }
      words = [];
    } else if (token === ';') {
      visit(
        words.map((word) => unquote(word)),
        block,
      );
      words = [];
    } else words.push(token);
  }
  return blocks;
}

/** nginx's server blocks. */
export function nginxServers(text: string): ServerBlock[] {
  return walkNginx(text, ([name, ...args], block) => {
    if (!block) return;
    if (name === 'server_name') block.names.push(...args.filter((host) => HOST_PATTERN.test(host)));
    else if (name === 'root' && args[0]) block.roots.push(args[0]);
    else if (name === 'access_log' && args[0] && args[0] !== 'off') block.accessLogs.push(args[0]);
    else if (name === 'error_log' && args[0]) block.errorLogs.push(args[0]);
    else if (name === 'listen') {
      const tls = args.some((arg) => arg === 'ssl' || arg === 'quic');
      if (tls) block.tls = true;
      const port = listenPort(args[0] ?? '');
      if (port !== null) block.listens.push({ port, tls });
    } else if (name === 'ssl' && args[0] === 'on') block.tls = true;
    else if (name === 'ssl_certificate' && args[0]) block.certificates.push(args[0]);
    else if (name === 'ssl_protocols') block.sslProtocols = args;
    else if (name === 'include' && args[0]) block.includes.push(args[0]);
  });
}

/** A `listen` address's port: `443`, `*:80`, `127.0.0.1:8080`, `[::]:443`; null for a socket or nothing usable. */
function listenPort(address: string): number | null {
  const port = Number(
    /^(?:\d{1,5}|(?:\*|[0-9.]{7,15}|\[[0-9a-fA-F:.]{2,45}\]):(\d{1,5}))$/.exec(address)?.[1] ?? address,
  );
  return Number.isInteger(port) && port >= 1 && port <= 65_535 ? port : null;
}

/**
 * The sites nginx serves (server observability: site checks), at most `max`: each server name once, with TLS and its
 * TLS port when any block of that name has one (a redirect block on 80 beside the site on 443), else its plain port.
 * A block that names no port listens on 80.
 */
export function nginxSites(servers: readonly ServerBlock[], max: number): DiscoveredSite[] {
  const sites = new Map<string, DiscoveredSite>();
  for (const block of servers) {
    const tls = block.listens.find((listen) => listen.tls);
    const plain = block.listens.find((listen) => !listen.tls);
    const site = tls
      ? { tls: true, port: tls.port }
      : block.tls
        ? { tls: true, port: 443 }
        : { tls: false, port: plain?.port ?? 80 };
    for (const name of block.names) {
      const known = sites.get(name);
      if (!known ? sites.size < max : !known.tls && site.tls) sites.set(name, { name, ...site });
    }
  }
  return [...sites.values()];
}

/** The last `name` directive outside every server block (the http block's, or a file's own), or null. */
export function nginxOutsideServers(text: string, name: string): string[] | null {
  let found: string[] | null = null;
  walkNginx(text, ([directive, ...args], block) => {
    if (!block && directive === name) found = args;
  });
  return found;
}

/** A log's parser, from what names it (nginx's directive, Supervisor's program) or else its path. */
function kindOf(path: string, hint: MonitorLogKind | null): MonitorLogKind {
  if (hint) return hint;
  if (/\/storage\/logs\/laravel(?:-\d{4}-\d{2}-\d{2})?\.log$/.test(path)) return 'laravel';
  if (path.startsWith('/var/log/nginx/')) return /error/.test(path) ? 'nginxError' : 'nginxAccess';
  if (/^\/var\/log\/php[0-9.]*-fpm\.log$|^\/var\/log\/php-fpm\//.test(path)) return 'phpFpm';
  if (/^\/var\/log\/(?:mysql|mariadb)\//.test(path)) return 'mysql';
  if (path.startsWith('/var/log/postgresql/')) return 'postgresql';
  if (path.startsWith('/var/log/redis/')) return 'redis';
  if (path === '/var/log/auth.log' || path === '/var/log/secure') return 'auth';
  return 'generic';
}

const fileName = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

export function parseDiscovery(framed: Framed, apps: readonly ServerApp[]): Discovery {
  // nginx's files, each a list of lines, then its server blocks.
  const confs = new Map<string, string[]>();
  for (const row of framed.rows('ngx')) {
    if (row.length !== 2) continue;
    const [file = '', line = ''] = row;
    const lines = confs.get(file) ?? [];
    lines.push(line);
    confs.set(file, lines);
  }
  const servers = [...confs.values()].flatMap((lines) => nginxServers(lines.join('\n')));
  const hints = new Map<string, MonitorLogKind>();
  for (const server of servers) {
    for (const path of server.accessLogs) hints.set(path, 'nginxAccess');
    for (const path of server.errorLogs) hints.set(path, 'nginxError');
  }
  for (const path of framed.rows('fpmlog').map(([p = '']) => p)) hints.set(path, 'phpFpm');
  for (const [, line = ''] of framed.rows('supconf')) {
    const found = /^\s*std(?:out|err)_logfile\s*=\s*(\S+)\s*$/.exec(line);
    if (found) hints.set(found[1]!, 'worker');
  }

  const appPaths = apps.map((app) => app.path);
  const files: DiscoveredFile[] = [];
  const add = (file: DiscoveredFile) => {
    if (files.length < FILES_MAX && !files.some((f) => f.path === file.path)) files.push(file);
  };
  for (const [path = '', exists = '', readable = ''] of framed.rows('logf')) {
    if (!isPlainPath(path, appPaths)) continue;
    add({
      kind: kindOf(path, hints.get(path) ?? null),
      path,
      label: fileName(path),
      exists: exists === '1',
      readable: readable === '1',
      rootReadable: exists === '1' && readable !== '1' && MONITOR_ROOT_LOGS.test(path),
      unusual: false,
    });
  }
  // A log nginx names that the Server didn't probe failed the pattern there: listed, never read.
  for (const [path, kind] of hints)
    if (!files.some((file) => file.path === path))
      add({
        kind,
        path: path.slice(0, 1024),
        label: fileName(path).slice(0, 256),
        exists: false,
        readable: false,
        rootReadable: false,
        unusual: !isPlainPath(path, appPaths),
      });

  const found = new Map<string, DiscoveredApp>();
  const envs = new Map(framed.rows('env').map(([path = '', readable = '']) => [path, readable === '1']));
  for (const [path = '', owner = '', live = ''] of framed.rows('app')) {
    const fromSeam = apps.find((app) => app.path === path);
    if (!fromSeam && !isPlainPath(path)) continue;
    const livePath = fromSeam?.livePath ?? path;
    found.set(path, {
      path,
      livePath,
      envFile: fromSeam ? fromSeam.envFile : `${path}/.env`,
      envReadable: envs.get(path) ?? false,
      from: fromSeam ? 'deploy' : 'nginx',
      owner: /^[a-z_][a-z0-9_-]{0,31}$/.test(owner) ? owner : null,
      liveRelease: live !== '' && /^[A-Za-z0-9._/@+-]{1,1024}$/.test(live) ? live : null,
    });
  }
  return {
    files,
    apps: [...found.values()],
    // The watcher runs the same checks, as many as its config takes.
    sites: nginxSites(servers, MONITOR_WATCHER_SITES_MAX),
    // Units worth watching: the known services installed, and any that failed (without systemd's list, those that
    // answered is-active).
    units: unitsOf(framed, 0)
      .filter((unit) => new RegExp(KNOWN_UNITS).test(unit.unit) || unit.state === 'failed')
      .map((unit) => unit.unit),
  };
}

/** Logs Debian and Ubuntu give the `adm` group to read. */
export const ADM_LOGS =
  /^\/var\/log\/(?:nginx\/|auth\.log|mysql\/|postgresql\/|redis\/|unattended-upgrades\/|syslog)/;

/** The check script's answer: whether root can read, its verdict on each path (null: may be read), the containers. */
export interface RootCheck {
  root: boolean;
  verdicts: ReadonlyMap<string, MonitorLogSourceReason | null>;
  containers: string[];
}

/** The app a log belongs to: under its live release's (or folder's) storage/logs. */
const appOf = (discovery: Discovery, path: string): DiscoveredApp | undefined =>
  discovery.apps.find(
    (app) => path.startsWith(`${app.livePath}/storage/logs/`) || path.startsWith(`${app.path}/`),
  );

/** Discovery as the sources the service keeps, its known units and its apps' live releases. */
/**
 * Whether a log is read as root, through the shared safe-read check: one root's folders hold that the login can't
 * read, or, for a root login, every one of root's own logs. A root login reads anything, so a file in an app's or a
 * user's folder is never read through it (a link there could point anywhere): the shared readers' rule (MON-7).
 */
export const readsAsRoot = (file: DiscoveredFile, rootLogin: boolean): boolean =>
  file.exists && (rootLogin ? MONITOR_ROOT_LOGS.test(file.path) : !file.readable && file.rootReadable);

export function discoveryRead(discovery: Discovery, login: LoginRead, check: RootCheck): DiscoveryRead {
  const rootLogin = login.login === 'root';
  const sources: DiscoveryRead['sources'] = [];
  const add = (source: DiscoveryRead['sources'][number]) => {
    if (
      sources.length < MONITOR_LOG_SOURCES_MAX &&
      source.id.length <= 256 &&
      !sources.some((s) => s.id === source.id)
    )
      sources.push(source);
  };
  for (const file of discovery.files) {
    const app = appOf(discovery, file.path);
    let root = false;
    let reason: MonitorLogSourceReason | null = null;
    if (file.unusual) reason = 'unusualPath';
    else if (!file.exists) reason = 'missing';
    else if (rootLogin && !readsAsRoot(file, true)) reason = 'unsafeLogPath';
    else if (readsAsRoot(file, rootLogin)) {
      // null is the check's "may be read"; a path it didn't answer for wasn't there.
      const verdict = !check.root
        ? 'sudoRequired'
        : check.verdicts.has(file.path)
          ? (check.verdicts.get(file.path) ?? null)
          : 'missing';
      root = verdict === null;
      reason =
        verdict === 'sudoRequired' && ADM_LOGS.test(file.path) && !login.groups.adm ? 'admGroup' : verdict;
    } else if (!file.readable) reason = 'unreadable';
    add({
      id: file.path,
      kind: file.kind,
      origin: 'file',
      label: file.label,
      locator: file.path,
      root,
      available: reason === null,
      reason,
      maskedBy: app?.envReadable ? 'env' : 'shape',
      appRoot: app ? app.livePath : null,
    });
  }
  if (login.tools.journalctl) {
    const reads = login.login === 'root' || login.groups.adm || login.groups.systemdJournal;
    for (const locator of [...discovery.units, KERNEL_LOCATOR])
      add({
        id: `journal:${locator}`,
        kind: 'journal',
        origin: 'journal',
        label: locator === KERNEL_LOCATOR ? 'kernel' : locator.replace(/\.(?:service|timer)$/, ''),
        locator,
        root: false,
        available: reads,
        reason: reads ? null : 'journalGroup',
        maskedBy: 'shape',
        appRoot: null,
      });
  }
  for (const container of check.containers.filter((name) => CONTAINER_PATTERN.test(name)))
    add({
      id: `docker:${container}`,
      kind: 'docker',
      origin: 'docker',
      label: container,
      locator: container,
      root: true,
      available: true,
      reason: null,
      maskedBy: 'shape',
      appRoot: null,
    });
  return {
    sources,
    knownUnits: discovery.units,
    releases: discovery.apps.map((app) => ({
      appPath: app.path,
      livePath: app.livePath,
      release: app.liveRelease,
    })),
    sites: discovery.sites,
  };
}
