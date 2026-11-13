import type { MonitorLogKind } from '@suite/contracts';

import type { ServerApp } from '#core/servers/server-apps';
import { unquote } from '#core/servers/probe';
import type { Framed } from './frame';
import type { DiscoveredApp, DiscoveredFile, DiscoveryRead } from './types';
import { HOST_PATTERN, isPlainPath, MONITOR_ROOT_LOGS } from './values';

// Discovery (monitor applet design §4.4 "Discovery"): the OS, nginx's sites (each server block's names, root, logs and
// TLS), PHP-FPM's versions and logs, the databases', Redis's, auth's and Supervisor's logs, and the apps: the
// server-apps seam's first, then any nginx root ending in /public whose folder holds `artisan`. Each log file comes
// with whether it is there and whether the login can read it; a path nginx names that fails the pattern is listed as
// unusual and never read.

const FILES_MAX = 200;
const NAMES_MAX = 16;

interface ServerBlock {
  names: string[];
  roots: string[];
  accessLogs: string[];
  errorLogs: string[];
  tls: boolean;
}

/** nginx's directives, by server block: comments gone, words split on whitespace, `{`, `}` and `;`. */
export function nginxServers(text: string): ServerBlock[] {
  const tokens = text
    .split('\n')
    .map((line) => line.replace(/(^|\s)#.*$/, ''))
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
        block = { names: [], roots: [], accessLogs: [], errorLogs: [], tls: false };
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
      if (block) {
        const [name, ...args] = words.map((word) => unquote(word));
        if (name === 'server_name') block.names.push(...args.filter((host) => HOST_PATTERN.test(host)));
        else if (name === 'root' && args[0]) block.roots.push(args[0]);
        else if (name === 'access_log' && args[0] && args[0] !== 'off') block.accessLogs.push(args[0]);
        else if (name === 'error_log' && args[0]) block.errorLogs.push(args[0]);
        else if (name === 'listen' && args.some((arg) => arg === 'ssl' || arg === 'quic')) block.tls = true;
        else if (name === 'ssl' && args[0] === 'on') block.tls = true;
      }
      words = [];
    } else words.push(token);
  }
  return blocks;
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

export function parseDiscovery(framed: Framed, apps: readonly ServerApp[]): DiscoveryRead {
  const release = new Map<string, string>();
  for (const line of framed.lines('os')) {
    const eq = line.indexOf('=');
    if (eq > 0) release.set(line.slice(0, eq), unquote(line.slice(eq + 1)).slice(0, 256));
  }
  const os = release.has('ID')
    ? {
        id: release.get('ID')!.slice(0, 64),
        version: (release.get('VERSION_ID') ?? '').slice(0, 64),
        pretty: release.get('PRETTY_NAME') ?? '',
        codename: release.get('VERSION_CODENAME')?.slice(0, 64) || null,
      }
    : null;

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
    const names = servers
      .filter((server) =>
        server.roots.some((root) => root === `${livePath}/public` || root.startsWith(`${path}/`)),
      )
      .flatMap((server) => server.names);
    found.set(path, {
      path,
      livePath,
      envFile: fromSeam ? fromSeam.envFile : `${path}/.env`,
      envReadable: envs.get(path) ?? false,
      from: fromSeam ? 'deploy' : 'nginx',
      projectId: fromSeam?.projectId ?? null,
      environmentKey: fromSeam?.environmentKey ?? null,
      owner: /^[a-z_][a-z0-9_-]{0,31}$/.test(owner) ? owner : null,
      liveRelease: live !== '' && /^[A-Za-z0-9._/@+-]{1,1024}$/.test(live) ? live : null,
      serverNames: [...new Set(names)].slice(0, NAMES_MAX),
      tls: servers.some(
        (server) => server.tls && server.roots.some((root) => root.startsWith(`${livePath}/`)),
      ),
    });
  }
  return {
    os,
    files,
    apps: [...found.values()],
    phpFpm: framed
      .rows('fpm')
      .map(([version = '']) => version)
      .filter((version) => /^\d{1,2}\.\d{1,2}$|^rhel$/.test(version)),
  };
}
