import { describe, expect, it } from 'vitest';

import { ReleaseGateRequestSchema, secretKeyPaths, TIMELINE_DATA_MAX_BYTES } from '#contracts/index';
import {
  DEPLOY_EVENTS,
  DEPLOY_METHODS,
  DEPLOY_REASONS,
  DEPLOY_SERVER_REASONS,
  DeployEnvironmentSettingsSchema,
  DeployFirewallLockoutDataSchema,
  DeployUnsafeValueDataSchema,
  FirewallRuleSchema,
  isCidr,
  ManagedPathSchema,
  SERVER_CHANGE_WARNINGS,
  SERVER_JOB_STEP_IDS,
  SERVER_JOBS_PAGE_MAX,
  SERVER_OPERATIONS_MAX,
  ServerChangeRequestSchema,
  ServerChangeSetSchema,
  ServerChangeTimelineDataSchema,
  ServerJobSchema,
  ServerManagedStateSchema,
  ServerProbeSchema,
  type ServerChangeSet,
  type ServerChangeTimelineData,
  type ServerJob,
  type ServerProbe,
} from '../index';

// Deploy Phase 2 plan §3.1–§3.5 and §5.6: the Server page's probe, state, change sets and jobs.

const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

const hash = 'a'.repeat(64);
const environment = { projectId: 'p1', environmentKey: 'staging' };

const probe: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 864_000,
  load: [0.12, 0.2, 0.18],
  memory: { totalKb: 4_015_000, availableKb: 2_310_000 },
  disk: { totalKb: 80_000_000, freeKb: 52_000_000 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [{ version: '8.3', fpm: 'active', cliDefault: true }],
  services: [{ id: 'mysql', installed: true, active: true, version: '8.0.39' }],
  tools: { nginx: '1.24.0', supervisor: '4.2.5', certbot: '2.9.0', ufw: '0.36.2' },
  probedAt: '2026-10-23T10:00:00.000Z',
};

const changeSet: ServerChangeSet = {
  changeSetId: 'cs-1',
  serverId: 's1',
  serverName: 'web-1',
  request: { area: 'site', ...environment, action: 'apply' },
  operations: [
    {
      kind: 'file',
      path: '/etc/nginx/sites-available/suite-var-www-shop.conf',
      owner: 'root',
      group: 'root',
      mode: '0644',
      before: null,
      beforeHash: null,
      after: '# managed\nserver {}\n',
      diff: '+# managed\n+server {}\n',
      drift: 'missing',
    },
    { kind: 'command', argv: ['nginx', '-t'], sudo: true, why: 'validate' },
    { kind: 'packages', install: ['php8.3-fpm'], remove: [], sources: ['ppa:ondrej/php'] },
  ],
  riskClass: 'write',
  rung: { rung: 'preview', source: 'default', team: null },
  context: environment,
  hash,
  serverReaches: ['ppa.launchpadcontent.net'],
  warnings: ['packagesStay'],
  createdAt: '2026-10-23T10:00:00.000Z',
  expiresAt: '2026-10-23T10:15:00.000Z',
};

const job: ServerJob = {
  jobId: 'job-1',
  serverId: 's1',
  serverName: 'web-1',
  area: 'site',
  action: 'apply',
  projectId: 'p1',
  environmentKey: 'staging',
  state: 'reverted',
  startedAt: '2026-10-23T10:01:00.000Z',
  finishedAt: '2026-10-23T10:01:09.000Z',
  failedStep: 'validate',
  reverted: true,
  steps: [
    { id: 'lock', state: 'ok', startedAt: '2026-10-23T10:01:00.000Z', durationMs: 40, exitCode: 0 },
    { id: 'validate', state: 'failed', startedAt: '2026-10-23T10:01:05.000Z', durationMs: 300, exitCode: 1 },
  ],
  changeSet,
  error: { code: 'TOOL_FAILED', message: 'nginx -t exited with code 1', retryable: false },
  failedTail: 'nginx: [emerg] unknown directive "servr"',
  guardDeadline: null,
};

describe('the probe and the managed state', () => {
  it('parses a probe, and caps what the server says', () => {
    expect(ServerProbeSchema.parse(probe)).toEqual(probe);
    expect(ok(ServerProbeSchema, { ...probe, os: null, supported: false, privilege: 'sudoPassword' })).toBe(
      true,
    );
    expect(ok(ServerProbeSchema, { ...probe, load: [1, 2] })).toBe(false);
    expect(ok(ServerProbeSchema, { ...probe, privilege: 'admin' })).toBe(false);
    expect(ok(ServerProbeSchema, { ...probe, home: 'deploy' })).toBe(false);
    expect(ok(ServerProbeSchema, { ...probe, os: { ...probe.os, pretty: 'x'.repeat(257) } })).toBe(false);
    expect(ok(ServerProbeSchema, { ...probe, services: [{ ...probe.services[0], id: 'mongodb' }] })).toBe(
      false,
    );
  });

  it('lists managed files with their drift, and what the server holds', () => {
    const state = {
      files: [
        {
          path: '/etc/nginx/sites-available/suite-var-www-shop.conf',
          area: 'site',
          drift: 'handEdited',
          projectLabel: 'shop',
          environmentKey: 'staging',
        },
        {
          path: '/etc/cron.d/suite-var-www-blog',
          area: 'cron',
          drift: 'foreign',
          projectLabel: null,
          environmentKey: null,
        },
      ],
      sites: [
        {
          name: 'suite-var-www-shop',
          domains: ['shop.example.com'],
          root: '/var/www/shop/current/public',
          php: '8.3',
          tls: true,
          enabled: true,
          environment,
        },
      ],
      workers: [{ program: 'suite-var-www-shop-queue', processes: 2, running: 2, environment }],
      cron: [
        {
          path: '/etc/cron.d/suite-var-www-shop',
          scheduler: true,
          jobs: [{ schedule: '0 3 * * *', command: 'php artisan report' }],
          environment,
        },
      ],
      firewall: {
        active: true,
        defaultIncoming: 'deny',
        rules: [{ action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: 'ssh' }],
      },
      certificates: [
        { name: 'suite-var-www-shop', domains: ['shop.example.com'], expiresAt: '2027-01-20T00:00:00Z' },
      ],
      environments: [{ ...environment, projectName: 'shop' }],
    };
    expect(ServerManagedStateSchema.parse(state)).toEqual(state);
    expect(ok(ServerManagedStateSchema, { ...state, firewall: null, certificates: null })).toBe(true);
    const file = state.files[0]!;
    expect(ok(ServerManagedStateSchema, { ...state, files: [{ ...file, drift: 'stale' }] })).toBe(false);
    expect(ok(ServerManagedStateSchema, { ...state, files: [{ ...file, area: 'firewall' }] })).toBe(false);
  });
});

describe('change requests', () => {
  const parses = (request: unknown) => ok(ServerChangeRequestSchema, request);

  it('takes every area of §5.6, and nothing else', () => {
    for (const request of [
      { area: 'site', ...environment, action: 'apply' },
      { area: 'site', ...environment, action: 'remove' },
      { area: 'tls', ...environment, action: 'issue' },
      { area: 'tls', ...environment, action: 'issue', email: 'ops@example.com' },
      { area: 'tls', ...environment, action: 'remove' },
      { area: 'php', version: '8.3', action: 'install' },
      { area: 'php', version: '8.4', action: 'remove' },
      { area: 'php', version: '8.2', action: 'cliDefault' },
      { area: 'service', service: 'mysql', action: 'install' },
      { area: 'service', service: 'mariadb', action: 'remove' },
      { area: 'service', service: 'postgresql', action: 'start' },
      { area: 'service', service: 'redis', action: 'restart' },
      { area: 'service', service: 'redis', action: 'stop' },
      { area: 'workers', ...environment, action: 'apply' },
      { area: 'workers', ...environment, action: 'restart' },
      { area: 'workers', ...environment, action: 'remove' },
      { area: 'cron', ...environment, action: 'apply' },
      { area: 'cron', ...environment, action: 'remove' },
      { area: 'firewall', action: 'apply', rules: [] },
      { area: 'firewall', action: 'enable' },
      { area: 'firewall', action: 'disable' },
      { area: 'keepLive', path: '/etc/nginx/sites-available/suite-var-www-shop.conf' },
    ])
      expect(parses(request), JSON.stringify(request)).toBe(true);
    for (const request of [
      { area: 'shell', command: 'id' },
      { area: 'site', ...environment, action: 'apply', root: '/etc' },
      { area: 'site', projectId: 'p1', action: 'apply' },
      { area: 'tls', ...environment, action: 'issue', email: 'not an email' },
      { area: 'php', version: '8', action: 'install' },
      { area: 'php', version: '8.3; id', action: 'install' },
      { area: 'service', service: 'mongodb', action: 'install' },
      { area: 'workers', ...environment, action: 'start' },
      { area: 'cron', ...environment, action: 'restart' },
      { area: 'firewall', action: 'apply' },
      { area: 'firewall', action: 'enable', rules: [] },
      { area: 'firewall', action: 'apply', rules: [], skipGuard: true },
    ])
      expect(parses(request), JSON.stringify(request)).toBe(false);
  });

  it('keeps Keep live to the managed paths', () => {
    for (const path of [
      '/etc/nginx/sites-available/suite-var-www-shop.conf',
      '/etc/php/8.3/fpm/pool.d/suite-var-www-shop.conf',
      '/etc/supervisor/conf.d/suite-var-www-shop-queue.conf',
      '/etc/cron.d/suite-var-www-shop',
      '/etc/letsencrypt/renewal-hooks/deploy/suite-reload-nginx',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(true);
    for (const path of [
      '/etc/sudoers',
      '/etc/nginx/nginx.conf',
      '/etc/nginx/sites-available/../../sudoers',
      '/etc/cron.d/a/b',
      '/etc/letsencrypt/live/x/privkey.pem',
      '/etc/php/8.3/fpm/php.ini',
      '/etc/cron.d/x y',
      'etc/cron.d/x',
    ])
      expect(ok(ManagedPathSchema, path), path).toBe(false);
  });
});

describe('firewall rules', () => {
  const rule = { action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: '' };

  it('takes IPv4 and IPv6 addresses and CIDRs, and refuses anything else', () => {
    for (const from of [
      '10.0.0.0/8',
      '192.168.4.7',
      '192.168.4.7/32',
      '0.0.0.0/0',
      '2001:db8::/32',
      '2001:db8::7',
      '::/0',
      '::1',
      'fe80::1:2:3:4/64',
      '::ffff:192.168.1.1',
    ])
      expect(isCidr(from), from).toBe(true);
    for (const from of [
      '10.0.0.0/33',
      '256.1.1.1',
      '10.0.0/8',
      '10.0.0.1/',
      '010.0.0.1',
      '2001:db8::/129',
      'gggg::/16',
      '2001:db8:::1',
      '1:2:3:4:5:6:7:8:9',
      '1.2.3.4 ',
      'any',
      '',
      'example.com',
    ])
      expect(isCidr(from), from).toBe(false);
    expect(ok(FirewallRuleSchema, { ...rule, from: '10.0.0.0/8' })).toBe(true);
    expect(ok(FirewallRuleSchema, { ...rule, from: 'example.com' })).toBe(false);
  });

  it('bounds ports, ranges, protocols and comments', () => {
    expect(ok(FirewallRuleSchema, rule)).toBe(true);
    expect(ok(FirewallRuleSchema, { ...rule, action: 'limit' })).toBe(true);
    expect(ok(FirewallRuleSchema, { ...rule, port: 6000, toPort: 6007, proto: 'udp' })).toBe(true);
    for (const patch of [
      { port: 0 },
      { port: 65_536 },
      { port: 6000, toPort: 5999 },
      { proto: 'icmp' },
      { action: 'reject' },
      { comment: 'ssh; ufw disable' },
      { comment: 'x'.repeat(65) },
      { port: 6000, toPort: 6001, proto: 'any' },
    ])
      expect(ok(FirewallRuleSchema, { ...rule, ...patch }), JSON.stringify(patch)).toBe(false);
  });
});

describe('change sets and jobs', () => {
  it('parses a change set, and caps operations, argv and file text', () => {
    expect(ServerChangeSetSchema.parse(changeSet)).toEqual(changeSet);
    const many = Array.from({ length: SERVER_OPERATIONS_MAX + 1 }, () => changeSet.operations[1]);
    expect(ok(ServerChangeSetSchema, { ...changeSet, operations: many })).toBe(false);
    const command = (patch: Record<string, unknown>) => ({
      ...changeSet,
      operations: [{ kind: 'command', argv: ['nginx', '-t'], sudo: true, why: 'validate', ...patch }],
    });
    expect(ok(ServerChangeSetSchema, command({ argv: Array(65).fill('x') }))).toBe(false);
    expect(ok(ServerChangeSetSchema, command({ argv: [] }))).toBe(false);
    expect(ok(ServerChangeSetSchema, command({ argv: ['x'.repeat(4097)] }))).toBe(false);
    expect(ok(ServerChangeSetSchema, command({ why: 'because' }))).toBe(false);
    const file = changeSet.operations[0]!;
    const big = 'x'.repeat(256 * 1024 + 1);
    for (const patch of [{ after: big }, { before: big }, { diff: big }, { mode: '644' }, { owner: 'Root' }])
      expect(
        ok(ServerChangeSetSchema, { ...changeSet, operations: [{ ...file, ...patch }] }),
        Object.keys(patch)[0],
      ).toBe(false);
    const packages = (patch: Record<string, unknown>) => ({
      ...changeSet,
      operations: [{ kind: 'packages', install: [], remove: [], sources: [], ...patch }],
    });
    expect(ok(ServerChangeSetSchema, packages({ install: ['php8.3-fpm', 'redis-server'] }))).toBe(true);
    expect(ok(ServerChangeSetSchema, packages({ install: ['-oAPT::x=1'] }))).toBe(false);
    expect(ok(ServerChangeSetSchema, packages({ sources: ['deb http://evil.example/ ./'] }))).toBe(false);
    expect(ok(ServerChangeSetSchema, { ...changeSet, warnings: ['nope'] })).toBe(false);
  });

  it('parses a job with its steps, and names the step ids of §3.1', () => {
    expect(ServerJobSchema.parse(job)).toEqual(job);
    expect(SERVER_JOB_STEP_IDS).toEqual([
      'lock',
      'verify',
      'packages',
      'files',
      'validate',
      'commands',
      'reload',
      'revert',
      'guard',
      'unlock',
    ]);
    expect(ok(ServerJobSchema, { ...job, steps: [{ ...job.steps[0], id: 'shell' }] })).toBe(false);
    expect(
      ok(ServerJobSchema, { ...job, state: 'waitingGuard', guardDeadline: '2026-10-23T10:03:00.000Z' }),
    ).toBe(true);
    expect(ok(ServerJobSchema, { ...job, projectId: null, environmentKey: null, area: 'firewall' })).toBe(
      true,
    );
    expect(ok(ServerJobSchema, { ...job, jobId: '../x' })).toBe(false);
  });

  it('timeline data names the change, never its contents', () => {
    const data: ServerChangeTimelineData = {
      jobId: 'job-1',
      server: 'web-1',
      area: 'site',
      action: 'apply',
      files: ['/etc/nginx/sites-available/suite-var-www-shop.conf'],
      outcome: 'reverted',
    };
    expect(ServerChangeTimelineDataSchema.parse(data)).toEqual(data);
    expect(secretKeyPaths(data)).toEqual([]);
    expect(JSON.stringify(data).length).toBeLessThan(TIMELINE_DATA_MAX_BYTES);
    expect(ok(ServerChangeTimelineDataSchema, { ...data, files: Array(201).fill('/etc/cron.d/x') })).toBe(
      false,
    );
  });

  it('applies only the change set the user saw, and routes job output like deploy output', () => {
    const apply = DEPLOY_METHODS['deploy.changes.apply'].params;
    expect(ok(apply, { changeSetId: 'cs-1', hash })).toBe(true);
    expect(ok(apply, { changeSetId: 'cs-1' })).toBe(false);
    expect(ok(apply, { changeSetId: 'cs-1', hash: 'A'.repeat(64) })).toBe(false);
    expect(DEPLOY_EVENTS['deploy.job.changed'].routing).toBe('broadcast');
    expect(DEPLOY_EVENTS['deploy.job.step'].routing).toBe('origin');
    const output = DEPLOY_EVENTS['deploy.job.output'].payload;
    expect(ok(output, { jobId: 'job-1', stepId: 'files', text: 'x'.repeat(64 * 1024) })).toBe(true);
    expect(ok(output, { jobId: 'job-1', stepId: null, text: 'x'.repeat(64 * 1024 + 1) })).toBe(false);
    expect(ok(DEPLOY_METHODS['deploy.jobs.list'].params, { serverId: 's1', limit: 201 })).toBe(false);
  });
});

describe('server refusals', () => {
  it('are deploy refusals, with the address and port of a lockout and the field of an unsafe value', () => {
    for (const reason of DEPLOY_SERVER_REASONS) expect(DEPLOY_REASONS).toContain(reason);
    expect(new Set(DEPLOY_REASONS).size).toBe(DEPLOY_REASONS.length);
    const lockout = { reason: 'firewallLockout', address: '192.168.4.7', port: 22 };
    expect(DeployFirewallLockoutDataSchema.parse(lockout)).toEqual(lockout);
    expect(ok(DeployFirewallLockoutDataSchema, { ...lockout, port: 0 })).toBe(false);
    expect(DeployUnsafeValueDataSchema.parse({ reason: 'unsafeValue', field: 'workers.0.command' })).toEqual({
      reason: 'unsafeValue',
      field: 'workers.0.command',
    });
  });
});

// Review of #263: every new string and list is bounded, since a bound added after the contract ships is a breaking
// narrowing (02 §12).
describe('bounds', () => {
  const long = 'x'.repeat(257);
  const environment = { projectId: 'p1', environmentKey: 'staging' };

  it('bounds every new Server id, change set id and cursor at 256 characters', () => {
    const cases: [keyof typeof DEPLOY_METHODS, Record<string, unknown>, string][] = [
      ['deploy.inspect', environment, 'serverId'],
      ['deploy.releases.list', environment, 'serverId'],
      ['deploy.lock.break', { ...environment, deployId: 'd-1' }, 'serverId'],
      ['deploy.runs.log', { deployId: 'd-1', offset: 0 }, 'serverId'],
      ['deploy.env.keys', environment, 'serverId'],
      ['deploy.env.changedSince', { deployId: 'd-1' }, 'serverId'],
      ['deploy.repoKey.get', environment, 'serverId'],
      ['deploy.servers.probe', {}, 'serverId'],
      ['deploy.servers.state', {}, 'serverId'],
      ['deploy.changes.plan', { request: { area: 'php', version: '8.3', action: 'install' } }, 'serverId'],
      ['deploy.changes.apply', { hash }, 'changeSetId'],
      ['deploy.changes.discard', {}, 'changeSetId'],
      ['deploy.jobs.list', { serverId: 's1' }, 'cursor'],
      ['deploy.jobs.list', {}, 'serverId'],
    ];
    for (const [name, params, key] of cases) {
      const schema = DEPLOY_METHODS[name].params;
      expect(ok(schema, { ...params, [key]: 's1' }), `${name} ${key}`).toBe(true);
      expect(ok(schema, { ...params, [key]: long }), `${name} ${key} long`).toBe(false);
      expect(ok(schema, { ...params, [key]: '' }), `${name} ${key} empty`).toBe(false);
    }
    for (const event of ['deploy.run.output', 'deploy.run.step'] as const) {
      const sample =
        event === 'deploy.run.output'
          ? { deployId: 'd-1', stepId: null, text: 'x' }
          : { deployId: 'd-1', step: job.steps[0] };
      expect(ok(DEPLOY_EVENTS[event].payload, { ...sample, serverId: long }), event).toBe(false);
    }
  });

  it('bounds a firewall rule’s source, a PHP version, a page of jobs and a change set’s warnings', () => {
    const rule = { action: 'allow', port: 22, toPort: null, proto: 'tcp', from: 'any', comment: '' };
    expect(ok(FirewallRuleSchema, { ...rule, from: `${'0:'.repeat(40)}0/8` })).toBe(false);
    for (const version of ['8.3', '10.0', '8.10']) {
      expect(ok(ServerChangeRequestSchema, { area: 'php', version, action: 'install' }), version).toBe(true);
      expect(
        ok(DeployEnvironmentSettingsSchema, {
          path: '/var/www/shop',
          site: { domains: ['a.example.com'], php: version },
        }),
        version,
      ).toBe(true);
    }
    for (const version of ['123.4', '8.123', `${'9'.repeat(400)}.1`]) {
      expect(ok(ServerChangeRequestSchema, { area: 'php', version, action: 'install' }), version).toBe(false);
      expect(
        ok(DeployEnvironmentSettingsSchema, {
          path: '/var/www/shop',
          site: { domains: ['a.example.com'], php: version },
        }),
        version,
      ).toBe(false);
    }
    const page = DEPLOY_METHODS['deploy.jobs.list'].result;
    const summary = { ...job, steps: undefined, changeSet: undefined };
    expect(ok(page, { jobs: Array(SERVER_JOBS_PAGE_MAX).fill(summary), nextCursor: null })).toBe(true);
    expect(ok(page, { jobs: Array(SERVER_JOBS_PAGE_MAX + 1).fill(summary), nextCursor: null })).toBe(false);
    expect(ok(ServerChangeSetSchema, { ...changeSet, warnings: [...SERVER_CHANGE_WARNINGS] })).toBe(true);
    expect(
      ok(ServerChangeSetSchema, { ...changeSet, warnings: [...SERVER_CHANGE_WARNINGS, 'packagesStay'] }),
    ).toBe(false);
  });

  it('asks the release gates about a bounded Project id', () => {
    const request = { environmentKey: 'production', ref: { branch: 'main' } };
    expect(ok(ReleaseGateRequestSchema, { ...request, projectId: 'p1' })).toBe(true);
    expect(ok(ReleaseGateRequestSchema, { ...request, projectId: long })).toBe(false);
    expect(ok(ReleaseGateRequestSchema, { ...request, projectId: '' })).toBe(false);
  });
});
