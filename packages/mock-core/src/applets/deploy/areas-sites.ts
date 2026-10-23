import { brand } from '@suite/brand';
import type { Server, ServerChangeRequest } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import {
  command,
  fileOp,
  fileWarnings,
  linkedEnvironment,
  ownerOf,
  writeFiles,
  type Planned,
} from './change-ops';
import { environmentFiles, sitePhp, type FakeMachine } from './machine';
import { refusal } from './refusals';
import { managedName, RENEWAL_HOOK, renewalHook, sitePaths, type Rendered } from './templates';

// Sites and TLS in the mock (deploy Phase 2 plan §3.4): the nginx file and PHP-FPM pool rendered from the project
// file's `site`, and certbot's certificate on the Server, which brings the TLS block and the renewal hook.

const exe = brand.executableName;

export async function planSite(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'site' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const site = env.settings.site;
  if (!site)
    throw refusal('INVALID_INPUT', 'noSite', `${env.environmentKey} has no site in the project file`);
  const { path } = env.settings;
  const name = managedName(path);
  const php = sitePhp(env);
  const owner = ownerOf(env);
  const files: (Rendered | { path: string; remove: true })[] =
    request.action === 'apply'
      ? environmentFiles(machine, env).filter((f) => f.area === 'site')
      : Object.values(sitePaths(path, php)).map((p) => ({ path: p, remove: true as const }));
  const operations = await Promise.all(files.map((file) => fileOp(machine, file, owner)));
  const enabled = `/etc/nginx/sites-enabled/${name}.conf`;
  operations.push(
    ...(request.action === 'apply'
      ? [
          command(machine, 'other', 'install', '-d', `/var/lib/${exe}/acme`),
          command(machine, 'link', 'ln', '-sfn', sitePaths(path, php).nginx, enabled),
        ]
      : [command(machine, 'remove', 'rm', '-f', '--', enabled)]),
    command(machine, 'validate', 'nginx', '-t'),
    command(machine, 'validate', `php-fpm${php}`, '-t'),
    command(machine, 'reload', 'systemctl', 'reload', `php${php}-fpm`),
    command(machine, 'reload', 'systemctl', 'reload', 'nginx'),
  );
  return {
    operations,
    riskClass: request.action === 'apply' ? 'write' : 'destructive',
    warnings: fileWarnings(operations, machine, server),
    serverReaches: [],
    effect: () => {
      writeFiles(machine, files, owner);
      if (request.action === 'remove') machine.sites.delete(name);
      else
        machine.sites.set(name, {
          name,
          domains: [...site.domains],
          root: `${path}/current/public`,
          php,
          tls: machine.certificates.some((c) => c.name === name),
          enabled: true,
          environment: { projectId: env.projectId, environmentKey: env.environmentKey },
        });
    },
  };
}

export async function planTls(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'tls' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const site = env.settings.site;
  if (!site) throw refusal('INVALID_INPUT', 'noSite', `${env.environmentKey} has no site to secure`);
  const name = managedName(env.settings.path);
  const issue = request.action === 'issue';
  const owner = ownerOf(env);
  const files = [
    ...environmentFiles(machine, env, issue).filter((f) => f.path.startsWith('/etc/nginx/')),
    ...(issue && !machine.files.has(RENEWAL_HOOK) ? [renewalHook()] : []),
  ];
  const operations = await Promise.all(
    files.map((file) => fileOp(machine, file, file.area === 'tls' ? null : owner)),
  );
  operations.push(
    issue
      ? command(
          machine,
          'issue',
          'certbot',
          'certonly',
          '--webroot',
          '-w',
          `/var/lib/${exe}/acme`,
          '--cert-name',
          name,
          ...site.domains.flatMap((domain) => ['-d', domain]),
          '--non-interactive',
          '--agree-tos',
          ...(request.email === undefined
            ? ['--register-unsafely-without-email']
            : ['--email', request.email]),
        )
      : command(machine, 'remove', 'certbot', 'delete', '--cert-name', name, '--non-interactive'),
    command(machine, 'validate', 'nginx', '-t'),
    command(machine, 'reload', 'systemctl', 'reload', 'nginx'),
  );
  return {
    operations,
    riskClass: 'write',
    warnings: [
      ...fileWarnings(operations, machine, server),
      ...(issue ? (['acmeNeedsPort80'] as const) : []),
    ],
    serverReaches: issue ? ['acme-v02.api.letsencrypt.org'] : [],
    effect: () => {
      for (const file of files)
        machine.files.set(file.path, {
          body: file.body,
          recorded: file.body,
          area: file.area,
          owner: file.area === 'tls' ? null : owner,
        });
      machine.certificates = machine.certificates.filter((c) => c.name !== name);
      if (issue)
        machine.certificates.push({
          name,
          domains: [...site.domains],
          expiresAt: new Date(mock.now().getTime() + 90 * 86_400_000).toISOString(),
        });
      const live = machine.sites.get(name);
      if (live) live.tls = issue;
    },
  };
}
