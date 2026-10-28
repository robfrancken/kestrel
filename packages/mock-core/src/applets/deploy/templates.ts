import { appletName, brand } from '@suite/brand';
import type { DeployEnvironmentSettings, ManagedFileArea } from '@suite/contracts';

// The files the Server page renders in the mock (deploy Phase 2 plan §3.2, §3.4): managed names, the header, and the
// nginx site, PHP-FPM pool, Supervisor programs, cron file and renewal hook, as the core's templates render them.

const exe = brand.executableName;

/** `<exe>-<slug of the deploy path>`: `/var/www/shop` → `<exe>-var-www-shop` (§3.4). */
export const managedName = (path: string): string =>
  `${exe}-${path.split('/').filter(Boolean).join('-').replaceAll('.', '_')}`;

export const shellQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

/** The header's first line (§3.2): the hash is the body's, and the rest is for people. */
export const headerLine = (
  comment: '#' | ';' | '//',
  hash: string,
  project: string,
  environmentKey: string,
): string =>
  `${comment} ${exe}-managed v1 sha256:${hash} · ${brand.name} ${appletName('deploy')} · ${project} · ${environmentKey} · do not edit: edits show as drift`;

export const commentOf = (path: string): '#' | ';' | '//' =>
  path.startsWith('/etc/php/') || path.startsWith('/etc/supervisor/')
    ? ';'
    : path.startsWith('/etc/apt/apt.conf.d/')
      ? '//' // apt's own syntax (deploy Phase 3 plan §1.2 item 13)
      : '#';

export interface Rendered {
  path: string;
  body: string;
  area: ManagedFileArea;
  mode: string;
}

export const sitePaths = (path: string, php: string) => ({
  nginx: `/etc/nginx/sites-available/${managedName(path)}.conf`,
  pool: `/etc/php/${php}/fpm/pool.d/${managedName(path)}.conf`,
});

/** The site's nginx file and PHP-FPM pool; the TLS block only once its certificate exists. */
export function renderSite(
  path: string,
  site: NonNullable<DeployEnvironmentSettings['site']>,
  php: string,
  appUser: string,
  tls: boolean,
): Rendered[] {
  const name = managedName(path);
  const paths = sitePaths(path, php);
  const listen = tls
    ? [
        '    listen 443 ssl;',
        `    ssl_certificate /etc/letsencrypt/live/${name}/fullchain.pem;`,
        `    ssl_certificate_key /etc/letsencrypt/live/${name}/privkey.pem;`,
      ]
    : ['    listen 80;'];
  const nginx = [
    'server {',
    ...listen,
    `    server_name ${site.domains.join(' ')};`,
    `    root ${path}/current/public;`,
    '    index index.php;',
    `    client_max_body_size ${site.clientMaxBodySize};`,
    `    access_log /var/log/nginx/${name}.access.log;`,
    `    error_log /var/log/nginx/${name}.error.log;`,
    `    location ^~ /.well-known/acme-challenge/ { root /var/lib/${exe}/acme; }`,
    '    location / { try_files $uri $uri/ /index.php?$query_string; }',
    '    location ~ \\.php$ {',
    `        fastcgi_pass unix:/run/php/${name}.sock;`,
    '        fastcgi_param SCRIPT_FILENAME $realpath_root$fastcgi_script_name;',
    '        include fastcgi_params;',
    '    }',
    '}',
    '',
  ].join('\n');
  const pool = [
    `[${name}]`,
    `user = ${appUser}`,
    `group = ${appUser}`,
    `listen = /run/php/${name}.sock`,
    'listen.owner = www-data',
    'listen.group = www-data',
    'listen.mode = 0660',
    'pm = dynamic',
    'pm.max_children = 10',
    'pm.start_servers = 2',
    'pm.min_spare_servers = 1',
    'pm.max_spare_servers = 3',
    '',
  ].join('\n');
  return [
    { path: paths.nginx, body: nginx, area: 'site', mode: '0644' },
    { path: paths.pool, body: pool, area: 'site', mode: '0644' },
  ];
}

export const workerPath = (path: string, worker: string): string =>
  `/etc/supervisor/conf.d/${managedName(path)}-${worker}.conf`;

/** A site's worker logs, as the core's workers area writes them: a folder per site that only root and its group read. */
export const workerLogFolder = (path: string): string =>
  `/var/log/${exe}/${managedName(path).slice(exe.length + 1)}`;

export function renderWorkers(
  path: string,
  settings: DeployEnvironmentSettings,
  appUser: string,
): Rendered[] {
  return (settings.workers ?? []).map((worker) => ({
    path: workerPath(path, worker.name),
    area: 'workers',
    mode: '0644',
    body: [
      `[program:${managedName(path)}-${worker.name}]`,
      `command=/bin/bash -lc ${shellQuote(worker.command)}`,
      `directory=${path}/current`,
      `user=${appUser}`,
      `numprocs=${worker.processes}`,
      'process_name=%(program_name)s_%(process_num)02d',
      'autostart=true',
      'autorestart=true',
      'stopasgroup=true',
      'killasgroup=true',
      'stopwaitsecs=3600',
      'redirect_stderr=true',
      `stdout_logfile=${workerLogFolder(path)}/${worker.name}.log`,
      '',
    ].join('\n'),
  }));
}

export const cronPath = (path: string): string => `/etc/cron.d/${managedName(path)}`;

export function renderCron(path: string, settings: DeployEnvironmentSettings, appUser: string): Rendered[] {
  const jobs = settings.cron ?? [];
  if (!settings.schedule && jobs.length === 0) return [];
  const lines = [
    'SHELL=/bin/bash',
    'PATH=/usr/local/bin:/usr/bin:/bin',
    ...(settings.schedule
      ? [`* * * * * ${appUser} cd ${path}/current && php artisan schedule:run >/dev/null 2>&1`]
      : []),
    ...jobs.map((job) => `${job.schedule} ${appUser} cd ${path}/current && ${job.command}`),
    '',
  ];
  return [{ path: cronPath(path), body: lines.join('\n'), area: 'cron', mode: '0644' }];
}

export const RENEWAL_HOOK = `/etc/letsencrypt/renewal-hooks/deploy/${exe}-reload-nginx`;

export const renewalHook = (): Rendered => ({
  path: RENEWAL_HOOK,
  body: '#!/bin/sh\nsystemctl reload nginx\n',
  area: 'tls',
  mode: '0755',
});
