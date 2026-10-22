import { brand } from '@suite/brand';
import {
  PREVIEW_TTL_MS,
  suiteError,
  type ApprovalContext,
  type DeployFirewallLockoutData,
  type DeployRungInfo,
  type FirewallRule,
  type PreviewRequiredData,
  type RiskClass,
  type Server,
  type ServerChangeRequest,
  type ServerChangeSet,
  type ServerChangeWarning,
  type ServerOperation,
  type ServerServiceId,
} from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';

import { sha256Hex } from '#mock-core/runtime/hash';
import { effective, registerPreview, requireApproval } from '#mock-core/runtime/protection';
import type { MockState } from '#mock-core/runtime/state';
import { serverLink, startJob } from './jobs';
import {
  commentOf,
  cronPath,
  driftOf,
  environmentFiles,
  fullText,
  headerLine,
  linkedEnvironments,
  machineOf,
  managedName,
  renewalHook,
  RENEWAL_HOOK,
  serverRecord,
  SERVICE_VERSIONS,
  sitePaths,
  sitePhp,
  workerPath,
  type FakeFile,
  type FakeMachine,
  type LinkedEnvironment,
  type Rendered,
} from './machine';
import { refusal } from './refusals';
import { deployStore } from './store';
import { approved, usableTarget } from './target';

// Change sets in the mock (deploy Phase 2 plan §3.1–§3.5): each request renders its files from the project file,
// diffs them against the fake Server's, and lists its commands as argv; the hash covers it all, and apply walks the
// change set's rung for exactly that hash before a job plays it. The firewall's guard refuses a rule set that drops this
// machine's SSH session (the fake `$SSH_CONNECTION` is 203.0.113.7, port 22).

const exe = brand.executableName;

interface Planned {
  operations: ServerOperation[];
  riskClass: RiskClass;
  warnings: ServerChangeWarning[];
  serverReaches: string[];
  effect: () => void;
  needsApproval?: { projectId: string; environmentKey: string };
}

const SERVICE_PACKAGES: Readonly<Record<ServerServiceId, { pkg: string; unit: string }>> = {
  mysql: { pkg: 'mysql-server', unit: 'mysql' },
  mariadb: { pkg: 'mariadb-server', unit: 'mariadb' },
  postgresql: { pkg: 'postgresql', unit: 'postgresql' },
  redis: { pkg: 'redis-server', unit: 'redis-server' },
};

const PHP_EXTENSIONS = [
  'cli',
  'mbstring',
  'xml',
  'curl',
  'zip',
  'mysql',
  'pgsql',
  'sqlite3',
  'bcmath',
  'intl',
  'gd',
  'redis',
];

/** A unified line diff of a file's whole text, before and after (an LCS: the files are small). */
export function lineDiff(path: string, before: string | null, after: string | null): string {
  const a = before === null ? [] : before.split('\n');
  const b = after === null ? [] : after.split('\n');
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const lines = [`--- ${before === null ? '/dev/null' : path}`, `+++ ${after === null ? '/dev/null' : path}`];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      lines.push(` ${a[i++]}`);
      j++;
    } else if (j < b.length && (i >= a.length || lcs[i]![j + 1]! >= lcs[i + 1]![j]!))
      lines.push(`+${b[j++]}`);
    else lines.push(`-${a[i++]}`);
  }
  return lines.join('\n');
}

const command = (
  machine: FakeMachine,
  why: (ServerOperation & { kind: 'command' })['why'],
  ...argv: string[]
): ServerOperation => ({
  kind: 'command',
  argv,
  sudo: machine.privilege !== 'root',
  why,
});

type Owner = NonNullable<FakeFile['owner']>;

const ownerOf = (env: LinkedEnvironment): Owner => ({
  projectId: env.projectId,
  environmentKey: env.environmentKey,
  projectName: env.projectName,
});

/** A file operation: the live text (header included) before, the rendered text after, and the diff. */
async function fileOp(
  machine: FakeMachine,
  file: Rendered | { path: string; remove: true },
  owner: Owner | null,
): Promise<ServerOperation> {
  const live = machine.files.get(file.path);
  const before = live ? await fullText(file.path, live, sha256Hex) : null;
  const body = 'body' in file ? file.body : null;
  const after =
    body === null
      ? null
      : `${headerLine(commentOf(file.path), await sha256Hex(body), owner?.projectName ?? '-', owner?.environmentKey ?? '-')}\n${body}`;
  return {
    kind: 'file',
    path: file.path,
    owner: 'root',
    group: 'root',
    mode: 'mode' in file ? file.mode : '0644',
    before,
    beforeHash: before === null ? null : await sha256Hex(before),
    after,
    diff: lineDiff(file.path, before, after),
    drift: live ? driftOf(live, 'body' in file ? file : undefined) : 'missing',
  };
}

/** Writes or removes the files of a change set on the fake Server, each recording its own body. */
function writeFiles(
  machine: FakeMachine,
  files: readonly (Rendered | { path: string; remove: true })[],
  owner: Owner | null,
): void {
  for (const file of files)
    if ('body' in file)
      machine.files.set(file.path, { body: file.body, recorded: file.body, area: file.area, owner });
    else machine.files.delete(file.path);
}

/** Warnings every file change set shares: what it overwrites, and an app user with passwordless sudo. */
function fileWarnings(
  operations: ServerOperation[],
  machine: FakeMachine,
  server: Server,
): ServerChangeWarning[] {
  const drifts = operations.flatMap((op) => (op.kind === 'file' ? [op.drift] : []));
  return [
    ...(drifts.includes('handEdited') ? (['handEditedOverwritten'] as const) : []),
    ...(drifts.includes('foreign') ? (['foreignFile'] as const) : []),
    ...(machine.appUser === server.user && machine.privilege === 'sudo' ? (['appUserSudo'] as const) : []),
  ];
}

function linkedEnvironment(
  mock: MockState,
  server: Server,
  request: { projectId: string; environmentKey: string },
): LinkedEnvironment & { settings: NonNullable<LinkedEnvironment['settings']> } {
  const env = linkedEnvironments(mock, server.id).find(
    (e) => e.projectId === request.projectId && e.environmentKey === request.environmentKey,
  );
  if (!env) throw refusal('NOT_FOUND', 'notLinked', `${server.name} isn’t linked to that environment`);
  if (env.settings === null)
    throw refusal('DEPLOY_TARGET_INVALID', 'noSettings', `The recipe has no entry for ${env.environmentKey}`);
  return env as LinkedEnvironment & { settings: NonNullable<LinkedEnvironment['settings']> };
}

// ── The areas ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function planSite(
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

async function planTls(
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

function planPhp(machine: FakeMachine, request: ServerChangeRequest & { area: 'php' }): Planned {
  const { version, action } = request;
  if (action === 'remove' && [...machine.sites.values()].some((site) => site.php === version))
    throw refusal('INVALID_INPUT', 'phpInUse', `A site still uses PHP ${version}`);
  if (action === 'cliDefault')
    return {
      operations: [
        command(machine, 'other', 'update-alternatives', '--set', 'php', `/usr/bin/php${version}`),
      ],
      riskClass: 'write',
      warnings: [],
      serverReaches: [],
      effect: () => {
        for (const php of machine.php) php.cliDefault = php.version === version;
      },
    };
  const packages = [`php${version}-fpm`, ...PHP_EXTENSIONS.map((ext) => `php${version}-${ext}`)];
  const install = action === 'install';
  return {
    operations: [
      {
        kind: 'packages',
        install: install ? packages : [],
        remove: install ? [] : packages,
        sources: install ? ['ppa:ondrej/php'] : [],
      },
      ...(install ? [command(machine, 'enable', 'systemctl', 'enable', '--now', `php${version}-fpm`)] : []),
    ],
    riskClass: install ? 'provision' : 'destructive',
    warnings: install ? ['packagesStay'] : [],
    serverReaches: install ? ['ppa.launchpadcontent.net', 'archive.ubuntu.com'] : [],
    effect: () => {
      machine.php = machine.php.filter((php) => php.version !== version);
      if (install) machine.php.push({ version, fpm: 'active', cliDefault: false });
    },
  };
}

function planService(machine: FakeMachine, request: ServerChangeRequest & { area: 'service' }): Planned {
  const { service, action } = request;
  const { pkg, unit } = SERVICE_PACKAGES[service];
  const set = (patch: Partial<FakeMachine['services'][number]> | null) => () => {
    const rest = machine.services.filter((s) => s.id !== service);
    const current = machine.services.find((s) => s.id === service);
    machine.services =
      patch === null
        ? rest
        : [
            ...rest,
            {
              id: service,
              installed: true,
              active: true,
              version: SERVICE_VERSIONS[service],
              ...current,
              ...patch,
            },
          ];
  };
  if (action === 'install')
    return {
      operations: [
        { kind: 'packages', install: [pkg], remove: [], sources: [] },
        command(machine, 'enable', 'systemctl', 'enable', '--now', unit),
      ],
      riskClass: 'provision',
      warnings: ['packagesStay'],
      serverReaches: ['archive.ubuntu.com'],
      effect: set({ installed: true, active: true }),
    };
  if (action === 'remove')
    return {
      operations: [{ kind: 'packages', install: [], remove: [pkg], sources: [] }],
      riskClass: 'destructive',
      warnings: ['dataStays'],
      serverReaches: [],
      effect: set(null),
    };
  return {
    operations: [command(machine, action, 'systemctl', action, unit)],
    riskClass: 'execute',
    warnings: [],
    serverReaches: [],
    effect: set({ active: action !== 'stop' }),
  };
}

async function planWorkers(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'workers' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const { path } = env.settings;
  const name = managedName(path);
  const owner = ownerOf(env);
  const environment = { projectId: env.projectId, environmentKey: env.environmentKey };
  const programs = (env.settings.workers ?? []).map((worker) => `${name}-${worker.name}`);
  if (request.action === 'restart')
    return {
      operations: programs.map((program) =>
        command(machine, 'restart', 'supervisorctl', 'restart', `${program}:*`),
      ),
      riskClass: 'execute',
      warnings: [],
      serverReaches: [],
      effect: () => undefined,
    };
  const wanted =
    request.action === 'apply' ? environmentFiles(machine, env).filter((f) => f.area === 'workers') : [];
  const stale = [...machine.files.keys()]
    .filter((p) => p.startsWith(workerPath(path, '')) && !wanted.some((f) => f.path === p))
    .map((p) => ({ path: p, remove: true as const }));
  const files = [...wanted, ...stale];
  const operations = await Promise.all(files.map((file) => fileOp(machine, file, owner)));
  operations.push(
    ...(request.action === 'apply'
      ? [command(machine, 'other', 'install', '-d', '-m', '0755', `/var/log/${exe}`)]
      : []),
    command(machine, 'validate', 'supervisorctl', 'avail'),
    command(machine, 'reload', 'supervisorctl', 'update'),
  );
  return {
    operations,
    riskClass: request.action === 'apply' ? 'write' : 'destructive',
    warnings: fileWarnings(operations, machine, server),
    serverReaches: [],
    ...(request.action === 'apply' ? { needsApproval: environment } : {}),
    effect: () => {
      writeFiles(machine, files, owner);
      machine.workers = [
        ...machine.workers.filter((w) => !w.program.startsWith(`${name}-`)),
        ...(request.action === 'apply'
          ? (env.settings.workers ?? []).map((w) => ({
              program: `${name}-${w.name}`,
              processes: w.processes,
              running: w.processes,
              environment,
            }))
          : []),
      ];
    },
  };
}

async function planCron(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'cron' },
): Promise<Planned> {
  const env = linkedEnvironment(mock, server, request);
  const owner = ownerOf(env);
  const rendered =
    request.action === 'apply' ? environmentFiles(machine, env).filter((f) => f.area === 'cron') : [];
  const files =
    rendered.length > 0 ? rendered : [{ path: cronPath(env.settings.path), remove: true as const }];
  const operations = await Promise.all(files.map((file) => fileOp(machine, file, owner)));
  return {
    operations,
    riskClass: 'write',
    warnings: fileWarnings(operations, machine, server),
    serverReaches: [],
    ...(request.action === 'apply'
      ? { needsApproval: { projectId: env.projectId, environmentKey: env.environmentKey } }
      : {}),
    effect: () => writeFiles(machine, files, owner),
  };
}

const ipv4 = (address: string): number | null => {
  const parts = address.split('.').map(Number);
  return parts.length === 4 && parts.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? parts.reduce((sum, n) => sum * 256 + n, 0)
    : null;
};

/** Whether ufw's rule `from` covers the address (IPv4 only, as the fake client is). */
function covers(from: string, address: string): boolean {
  if (from === 'any') return true;
  const [net = '', bits = '32'] = from.split('/');
  const base = ipv4(net);
  const ip = ipv4(address);
  if (base === null || ip === null) return false;
  const size = 2 ** (32 - Number(bits));
  return Math.floor(base / size) === Math.floor(ip / size);
}

/** §3.5: walks the rules in order, first match wins, default deny; refuses a set that drops this machine's session. */
function guard(rules: readonly FirewallRule[], client: FakeMachine['client']): { restricted: boolean } {
  const match = rules.find(
    (rule) =>
      (rule.proto === 'tcp' || rule.proto === 'any') &&
      client.port >= rule.port &&
      client.port <= (rule.toPort ?? rule.port) &&
      covers(rule.from, client.address),
  );
  if (match === undefined || match.action === 'deny')
    throw suiteError(
      'INVALID_INPUT',
      `These rules would drop this machine’s SSH session (${client.address}, port ${client.port})`,
      {
        hint: `Allow tcp port ${client.port} from ${client.address} first.`,
        data: {
          reason: 'firewallLockout',
          address: client.address,
          port: client.port,
        } satisfies DeployFirewallLockoutData,
      },
    );
  return { restricted: match.from !== 'any' };
}

const ufwArgv = (rule: FirewallRule): string[] => [
  'ufw',
  rule.action,
  ...(rule.proto === 'any' ? [] : ['proto', rule.proto]),
  'from',
  rule.from,
  'to',
  'any',
  'port',
  rule.toPort === null ? String(rule.port) : `${rule.port}:${rule.toPort}`,
  ...(rule.comment === '' ? [] : ['comment', rule.comment]),
];

function planFirewall(machine: FakeMachine, request: ServerChangeRequest & { area: 'firewall' }): Planned {
  const { firewall } = machine;
  if (request.action === 'disable')
    return {
      operations: [command(machine, 'firewall', 'ufw', 'disable')],
      riskClass: 'provision',
      warnings: [],
      serverReaches: [],
      effect: () => {
        firewall.active = false;
      },
    };
  const rules = request.action === 'apply' ? request.rules : firewall.rules;
  const { restricted } = guard(rules, machine.client);
  const operations: ServerOperation[] =
    request.action === 'apply'
      ? [
          ...firewall.rules.map((_, n) =>
            command(machine, 'firewall', 'ufw', '--force', 'delete', String(firewall.rules.length - n)),
          ),
          ...rules.map((rule) => command(machine, 'firewall', ...ufwArgv(rule))),
        ]
      : [command(machine, 'firewall', 'ufw', '--force', 'enable')];
  return {
    operations,
    riskClass: 'provision',
    warnings: [
      ...(restricted ? (['sshRestricted'] as const) : []),
      ...(!firewall.active && request.action === 'apply' ? (['firewallInactive'] as const) : []),
    ],
    serverReaches: [],
    effect: () => {
      if (request.action === 'apply') firewall.rules = structuredClone(rules);
      else firewall.active = true;
    },
  };
}

async function planKeepLive(
  machine: FakeMachine,
  request: ServerChangeRequest & { area: 'keepLive' },
): Promise<Planned> {
  const file = machine.files.get(request.path);
  if (!file || file.recorded === null || file.recorded === file.body)
    throw refusal('INVALID_INPUT', 'notManaged', `${request.path} has no hand edit to keep`);
  const before = await fullText(request.path, file, sha256Hex);
  const after = await fullText(request.path, { ...file, recorded: file.body }, sha256Hex);
  return {
    operations: [
      {
        kind: 'file',
        path: request.path,
        owner: 'root',
        group: 'root',
        mode: file.area === 'tls' ? '0755' : '0644',
        before,
        beforeHash: await sha256Hex(before),
        after,
        diff: lineDiff(request.path, before, after),
        drift: 'handEdited',
      },
    ],
    riskClass: 'write',
    warnings: [],
    serverReaches: [],
    effect: () => {
      file.recorded = file.body;
    },
  };
}

function planArea(
  mock: MockState,
  server: Server,
  machine: FakeMachine,
  request: ServerChangeRequest,
): Planned | Promise<Planned> {
  switch (request.area) {
    case 'site':
      return planSite(mock, server, machine, request);
    case 'tls':
      return planTls(mock, server, machine, request);
    case 'php':
      return planPhp(machine, request);
    case 'service':
      return planService(machine, request);
    case 'workers':
      return planWorkers(mock, server, machine, request);
    case 'cron':
      return planCron(mock, server, machine, request);
    case 'firewall':
      return planFirewall(machine, request);
    case 'keepLive':
      return planKeepLive(machine, request);
  }
}

// ── Plan, apply, discard ──────────────────────────────────────────────────────────────────────────────────────────

const contextOf = (server: Server, request: ServerChangeRequest): ApprovalContext =>
  'projectId' in request
    ? { projectId: request.projectId, environmentKey: request.environmentKey }
    : { tag: server.environment, name: server.name };

function rungFor(mock: MockState, context: ApprovalContext, riskClass: RiskClass): DeployRungInfo {
  const { policy } = effective(mock, context);
  const source = policy.sources[riskClass];
  return { rung: policy.rungs[riskClass], source, team: source === 'team' ? policy.team : null };
}

/** Facts only: `site apply · shop-staging · 2 files, 6 commands`. */
function summaryOf(changeSet: Pick<ServerChangeSet, 'request' | 'serverName' | 'operations'>): string {
  const { request, operations } = changeSet;
  const count = (kind: ServerOperation['kind']) => operations.filter((op) => op.kind === kind).length;
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  const action = 'action' in request ? request.action : 'apply';
  return `${request.area} ${action} · ${changeSet.serverName} · ${plural(count('file'), 'file')}, ${plural(count('command'), 'command')}`;
}

/** deploy.changes.plan. INVALID_INPUT `sudoRequired` before anything else without root or passwordless sudo. */
export async function planChange(
  mock: MockState,
  params: { serverId: string; request: ServerChangeRequest },
): Promise<ServerChangeSet> {
  const server = serverRecord(mock, params.serverId);
  const machine = machineOf(mock, server.id);
  if (machine.privilege !== 'root' && machine.privilege !== 'sudo')
    throw refusal(
      'INVALID_INPUT',
      'sudoRequired',
      `${server.name} needs root or passwordless sudo for changes`,
      `Add "${server.user} ALL=(ALL) NOPASSWD: ALL" to its sudoers. ${brand.name} never asks for a sudo password.`,
    );
  if (machine.appUser === 'root' && ['site', 'workers', 'cron'].includes(params.request.area))
    throw refusal(
      'INVALID_INPUT',
      'appUserRoot',
      'The deploy path belongs to root: the app never runs as root',
    );
  const planned = await planArea(mock, server, machine, params.request);
  const context = contextOf(server, params.request);
  const createdAt = mock.iso();
  const facts = {
    serverId: server.id,
    request: structuredClone(params.request),
    operations: planned.operations,
    riskClass: planned.riskClass,
    createdAt,
  };
  const hash = await sha256Hex(JSON.stringify({ applet: 'deploy', ...facts }));
  const changeSet: ServerChangeSet = {
    changeSetId: `cs_${mock.id()}`,
    serverName: server.name,
    ...facts,
    rung: rungFor(mock, context, planned.riskClass),
    context,
    hash,
    serverReaches: planned.serverReaches,
    warnings: planned.warnings,
    expiresAt: new Date(Date.parse(createdAt) + PREVIEW_TTL_MS).toISOString(),
  };
  register(mock, changeSet);
  deployStore(mock).changeSets.set(changeSet.changeSetId, {
    changeSet,
    effect: planned.effect,
    needsApproval: planned.needsApproval ?? null,
  });
  return structuredClone(changeSet);
}

const register = (mock: MockState, changeSet: ServerChangeSet): void => {
  registerPreview(mock, {
    applet: 'deploy',
    riskClass: changeSet.riskClass,
    target: changeSet.serverName,
    payloadHash: changeSet.hash,
    summary: summaryOf(changeSet),
  });
};

const stale = (riskClass: RiskClass, target: string, reason: PreviewRequiredData['reason']) =>
  suiteError(
    'PREVIEW_REQUIRED',
    reason === 'missing'
      ? 'Review the changes first'
      : reason === 'expired'
        ? 'The changes are older than 15 minutes'
        : 'The changes differ from the ones you saw',
    {
      hint: 'Review the changes again, then apply them.',
      data: { riskClass, target, reason } satisfies PreviewRequiredData,
    },
  );

/** deploy.changes.apply: the change set the user saw (`hash`), on its rung, then a job; each change set applies once. */
export async function applyChange(
  mock: MockState,
  params: { changeSetId: string; hash: string },
  origin: OriginPort,
  signal: AbortSignal,
): Promise<{ jobId: string }> {
  const { changeSets } = deployStore(mock);
  const change = changeSets.get(params.changeSetId);
  if (!change) throw stale('write', params.changeSetId, 'missing');
  const { changeSet } = change;
  if (params.hash !== changeSet.hash) throw stale(changeSet.riskClass, changeSet.serverName, 'mismatch');
  if (mock.now().getTime() > Date.parse(changeSet.expiresAt)) {
    changeSets.delete(params.changeSetId);
    throw stale(changeSet.riskClass, changeSet.serverName, 'expired');
  }
  if (change.needsApproval) {
    const target = usableTarget(mock, change.needsApproval.projectId, change.needsApproval.environmentKey);
    if (!approved(mock, target))
      throw refusal(
        'DEPLOY_TARGET_INVALID',
        'recipeNotApproved',
        `This machine hasn’t allowed the worker and cron lines for ${target.environment.name}`,
      );
  }
  try {
    await requireApproval(
      mock,
      {
        applet: 'deploy',
        riskClass: changeSet.riskClass,
        target: changeSet.serverName,
        context: changeSet.context,
        previewHash: changeSet.hash,
        summary: summaryOf(changeSet),
        link: serverLink(changeSet.serverId),
      },
      origin,
      signal,
    );
  } catch (error) {
    // A declined prompt used the preview up: register it again while the change set is valid.
    if (changeSets.has(params.changeSetId)) register(mock, changeSet);
    throw error;
  }
  if (!changeSets.delete(params.changeSetId))
    throw stale(changeSet.riskClass, changeSet.serverName, 'missing');
  return { jobId: startJob(mock, change, origin) };
}

export function discardChange(mock: MockState, changeSetId: string): void {
  deployStore(mock).changeSets.delete(changeSetId);
}
