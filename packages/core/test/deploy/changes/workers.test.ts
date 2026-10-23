import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import {
  DEFAULT_SAFETY_LADDER,
  effectivePolicy,
  type DeployEnvironmentSettings,
  type DeployProjectSection,
  type DeployWorker,
  type Project,
  type Server,
  type ServerChangeRequest,
  type ServerProbe,
} from '@suite/contracts';
import { afterAll, describe, expect, it } from 'vitest';

import type { LinkedEnvironment, PlannedFile, PlannedOperation } from '#core/applets/deploy/changes/area';
import { AREAS } from '#core/applets/deploy/changes/areas';
import { workers } from '#core/applets/deploy/changes/areas/workers';
import { stampHeader } from '#core/applets/deploy/changes/header';
import { createServerChanges } from '#core/applets/deploy/changes/plan';
import type { LiveFile } from '#core/applets/deploy/changes/read';
import { managedName } from '#core/applets/deploy/changes/templates';
import type { JobStart } from '#core/applets/deploy/jobs/jobs';
import { projectFilePath } from '#core/projects/file';
import { createMemoryStore } from '#core/store/memory';
import { windowA } from '../../runtime/fakes';
import { createTestDeployServer } from '../test-server';

// Supervisor workers (deploy Phase 2 plan §3.4, §4.2, PR 12): a program per worker, root's file at a managed path,
// run as the app's user in `current`, logging only into a root-owned folder. Each command line goes through
// Supervisor's shlex as `/bin/bash -lc '<line>'`, and anything Supervisor's ini would read otherwise is refused:
// a newline (a new [section]), NUL, `%` (its expansion), or whitespace before `;` or `#` (a comment).

/** Recorded with Python's shlex.split, which Supervisor uses for `command` (the table's generator is in the PR). */
const SHLEX = JSON.parse(readFileSync(new URL('./supervisor-shlex.json', import.meta.url), 'utf8')) as Array<{
  command: string;
  line: string;
  split: string[];
}>;

const exe = brand.executableName;
const name = managedName('/var/www/shop');
const slug = name.slice(exe.length + 1);
const file = (worker: string) => `/etc/supervisor/conf.d/${name}-${worker}.conf`;
/** The programs a change set may run (review of #284). */
const PROGRAMS = /^(?:supervisorctl|install)$/;

const server = { id: 'srv1', name: 'web-1', user: 'deploy', environment: 'staging' } as Server;
const probe: ServerProbe = {
  os: { id: 'ubuntu', version: '24.04', pretty: 'Ubuntu 24.04.1 LTS' },
  supported: true,
  uptimeSeconds: 100,
  load: [0, 0, 0],
  memory: { totalKb: 1, availableKb: 1 },
  disk: { totalKb: 1, freeKb: 1 },
  privilege: 'sudo',
  home: '/home/deploy',
  php: [{ version: '8.3', fpm: 'active', cliDefault: true }],
  services: [],
  tools: { nginx: null, supervisor: '4.2.5', certbot: null, ufw: null },
  probedAt: '2026-10-24T09:00:00.000Z',
};

const QUEUE: DeployWorker = { name: 'queue', command: 'php artisan queue:work --tries=3', processes: 2 };

function environment(
  settings: Partial<DeployEnvironmentSettings> = {},
  recipe: Record<string, unknown> = { strategy: 'releases', php: '8.3' },
): LinkedEnvironment {
  return {
    project: { id: 'p1', name: 'Shop' } as Project,
    environment: { key: 'staging', name: 'Staging', tag: 'staging' },
    settings: { path: '/var/www/shop', workers: [QUEUE], ...settings },
    section: { recipe, environments: {} } as unknown as DeployProjectSection,
  };
}

const request = (
  action: 'apply' | 'remove' | 'restart',
): Extract<ServerChangeRequest, { area: 'workers' }> => ({
  area: 'workers',
  projectId: 'p1',
  environmentKey: 'staging',
  action,
});

const plan = (
  action: 'apply' | 'remove' | 'restart',
  env = environment(),
  live = new Map<string, LiveFile>(),
  options: { probe?: ServerProbe; appUser?: string } = {},
) =>
  workers.plan({
    request: request(action),
    server,
    probe: options.probe ?? probe,
    privilege: 'sudo',
    environment: env,
    appUser: options.appUser ?? 'deploy',
    live,
  });

const files = (operations: PlannedOperation[]) =>
  operations.filter((op): op is PlannedFile => op.kind === 'file');
const argvs = (operations: PlannedOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));
const live = (entries: Array<[string, string]>) =>
  new Map<string, LiveFile>(
    entries.map(([at, body]) => [at, { kind: 'file', text: stampHeader(at, body, null), hash: 'h' }]),
  );

describe('the workers area', () => {
  it('is the workers area of the change-set engine, and reads every managed file as the app’s user', () => {
    expect(AREAS.workers).toBe(workers);
    expect(workers.reads(request('apply'), environment())).toEqual({
      paths: [],
      appUser: true,
      managed: true,
    });
  });

  it('renders a program per worker: root’s file, run as the app’s user, logging into a root-owned folder', async () => {
    const planned = plan('apply');
    expect(planned).toMatchObject({ riskClass: 'write', needsApprovedRecipe: true });
    expect(files(planned.operations).map((op) => [op.path, op.owner, op.group, op.mode])).toEqual([
      [file('queue'), 'root', 'root', '0644'],
    ]);
    const body = files(planned.operations)[0]?.body ?? '';
    expect(body).toContain(`[program:${name}-queue]\n`);
    expect(body).toContain('user=deploy\n');
    expect(body).toContain('directory=/var/www/shop/current\n');
    expect(body).toContain(`stdout_logfile=/var/log/${exe}/${slug}-queue.log\n`);
    expect(body).toContain(`environment=PATH="/var/www/shop/.${exe}/bin:/usr/local/bin:/usr/bin:/bin"\n`);
    await expect(body.replaceAll(exe, '<exe>')).toMatchFileSnapshot('golden/worker.conf.golden');
    // Without the recipe's PHP version, the PATH stays Supervisor's own; the script strategy runs in its checkout.
    const plain = plan('apply', environment({}, { strategy: 'script' }));
    const scripted = files(plain.operations)[0]?.body ?? '';
    expect(scripted).not.toContain('environment=');
    expect(scripted).toContain('directory=/var/www/shop\n');
  });

  it('writes each command so Supervisor’s shlex splits it back into bash -lc and the exact line', () => {
    for (const row of SHLEX) {
      const env = environment({ workers: [{ ...QUEUE, command: row.command }] });
      const body = files(plan('apply', env).operations)[0]?.body ?? '';
      expect(body).toContain(`\ncommand=${row.line}\n`);
      expect(row.split).toEqual(['/bin/bash', '-lc', row.command]);
    }
  });

  it('makes the log folder, writes, checks with supervisorctl avail, then updates Supervisor', () => {
    const { operations } = plan('apply');
    expect(operations.map((op) => (op.kind === 'command' ? op.why : op.kind))).toEqual([
      'other',
      'file',
      'validate',
      'reload',
    ]);
    expect(argvs(operations)).toEqual([
      ['install', '-d', '-m', '0755', `/var/log/${exe}`],
      ['supervisorctl', 'avail'],
      ['supervisorctl', 'update'],
    ]);
    expect(argvs(operations).every((argv) => PROGRAMS.test(argv[0] ?? ''))).toBe(true);
  });

  it('removes the site’s workers no longer listed, and never another site’s', () => {
    const other = managedName('/var/www/shop-api');
    const found = live([
      [file('queue'), '[program:x]\ndirectory=/var/www/shop/current\n'],
      [file('old'), '[program:y]\ndirectory=/var/www/shop/current\n'],
      // Its name starts like this site's: shop-api's worker `queue`, or shop's `api-queue`. Its folder says.
      [`/etc/supervisor/conf.d/${other}-queue.conf`, '[program:z]\ndirectory=/var/www/shop-api/current\n'],
    ]);
    expect(
      files(plan('apply', environment(), found).operations).map((op) => [op.path, op.body === null]),
    ).toEqual([
      [file('queue'), false],
      [file('old'), true],
    ]);
    const removed = plan('remove', environment(), found);
    expect(removed).toMatchObject({ riskClass: 'destructive' });
    expect(removed.needsApprovedRecipe).toBeUndefined();
    expect(files(removed.operations).map((op) => [op.path, op.body])).toEqual([
      [file('old'), null],
      [file('queue'), null],
    ]);
    expect(argvs(removed.operations)).toEqual([
      ['supervisorctl', 'avail'],
      ['supervisorctl', 'update'],
    ]);
  });

  it('restarts every worker of the site', () => {
    const restarted = plan('restart', environment({ workers: [QUEUE, { ...QUEUE, name: 'mail' }] }));
    expect(restarted).toMatchObject({ riskClass: 'execute' });
    expect(argvs(restarted.operations)).toEqual([
      ['supervisorctl', 'restart', `${name}-queue:*`],
      ['supervisorctl', 'restart', `${name}-mail:*`],
    ]);
  });

  it('refuses a Server without Supervisor', () => {
    const bare = { ...probe, tools: { ...probe.tools, supervisor: null } };
    expect(() => plan('apply', environment(), new Map(), { probe: bare })).toThrow(
      expect.objectContaining({ data: { reason: 'toolMissing' } }),
    );
  });
});

describe('what a Supervisor program refuses (§4.2, review focus 1)', () => {
  const refused = (field: string, env: LinkedEnvironment, appUser?: string) => {
    let caught: unknown;
    try {
      plan('apply', env, new Map(), appUser === undefined ? {} : { appUser });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'unsafeValue', field } });
  };

  it.each([
    'php artisan queue:work --queue=high #fast',
    'php artisan queue:work\t; rm -rf ~',
    'php artisan queue:work\u0085#x',
    'php artisan queue:work --name=%(ENV_HOME)s',
    'php artisan queue:work\n[program:evil]\ncommand=/bin/sh',
    'php artisan queue:work\u0000',
    'php artisan queue:work\u2028[program:evil]',
    '   ',
  ])('refuses the command %j, naming the field', (command) => {
    refused('workers.0.command', environment({ workers: [{ ...QUEUE, command }] }));
  });

  it.each(['Queue', 'q;x', 'q]\n[program:evil', '-queue', 'q'.repeat(33)])(
    'refuses the name %j',
    (worker) => {
      refused('workers.0.name', environment({ workers: [{ ...QUEUE, name: worker }] }));
    },
  );

  it.each([0, 33, 1.5])('refuses %j processes', (processes) => {
    refused('workers.0.processes', environment({ workers: [{ ...QUEUE, processes }] }));
  });

  it('refuses an app user Supervisor would read otherwise, and a deploy path with a quote', () => {
    refused('appUser', environment(), 'deploy\nuser=root');
    refused('path', environment({ path: '/var/www/"shop"' }));
  });
});

describe('workers through the engine', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  });

  it('applies only once main approved the recipe’s worker lines (recipeNotApproved, Q9)', async () => {
    const store = createMemoryStore();
    const saved = store.servers.insert({
      name: 'web-1',
      host: 'web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent',
      keyPath: null,
      jumpHosts: [],
      environment: 'staging',
      color: null,
      secretPolicy: 'store',
    });
    const root = mkdtempSync(path.join(tmpdir(), 'deploy-workers-'));
    dirs.push(root);
    const environments = [{ key: 'staging', name: 'Staging', tag: 'staging' as const }];
    mkdirSync(path.dirname(projectFilePath(root)), { recursive: true });
    writeFileSync(
      projectFilePath(root),
      JSON.stringify({
        version: 1,
        name: 'Shop',
        environments,
        deploy: {
          recipe: { strategy: 'releases', repository: 'git@github.com:example/shop.git' },
          environments: { staging: { path: '/var/www/shop', workers: [QUEUE] } },
        },
      }),
    );
    const { id: projectId } = store.projects.insert({
      rootPath: root,
      data: {
        name: 'Shop',
        color: null,
        environments,
        detected: {
          laravel: true,
          phpConstraint: null,
          nodeEngines: null,
          gitRemote: null,
          defaultBranch: null,
          envDatabase: null,
        },
        lastGoodFile: null,
      },
    });
    store.projectLinks.add({
      projectId,
      environmentKey: 'staging',
      applet: 'shared',
      kind: 'server',
      targetId: saved.id,
    });
    const project = {
      id: projectId,
      name: 'Shop',
      rootPath: root,
      missing: false,
      environments,
    } as unknown as Project;
    const fake = createTestDeployServer();
    const starts: JobStart[] = [];
    const approved = { value: false };
    const asked: Array<[string, string]> = [];
    const changes = createServerChanges({
      store,
      projects: { get: () => Promise.resolve(project) },
      protection: {
        effective: () =>
          Promise.resolve(
            effectivePolicy({
              tag: 'staging',
              environment: null,
              personal: DEFAULT_SAFETY_LADDER,
              floor: null,
            }),
          ),
        registerPreview: () => ({ previewId: 'pv1' }),
        requireApproval: () => Promise.resolve({ approvalId: 'ap1' }),
      },
      jobs: {
        start: (input) => {
          starts.push(input);
          return Promise.resolve({ jobId: 'job_1' });
        },
      },
      open: (serverId) => fake.open(serverId, windowA),
      by: 'Ada',
      recipeApproved: (id, environmentKey) => {
        asked.push([id, environmentKey]);
        return Promise.resolve(approved.value);
      },
    });
    const workersOf = () =>
      changes.plan(saved.id, { ...request('apply'), projectId, environmentKey: 'staging' }, windowA);
    const first = await workersOf();
    await expect(changes.apply(first.changeSetId, first.hash, windowA)).rejects.toMatchObject({
      code: 'DEPLOY_TARGET_INVALID',
      data: { reason: 'recipeNotApproved' },
    });
    expect(starts).toEqual([]);
    approved.value = true;
    const second = await workersOf();
    await expect(changes.apply(second.changeSetId, second.hash, windowA)).resolves.toEqual({
      jobId: 'job_1',
    });
    expect(asked).toEqual([
      [projectId, 'staging'],
      [projectId, 'staging'],
    ]);
    // Removing workers runs none of the recipe's lines: no approval needed.
    const removal = await changes.plan(
      saved.id,
      { ...request('remove'), projectId, environmentKey: 'staging' },
      windowA,
    );
    await changes.apply(removal.changeSetId, removal.hash, windowA);
    expect(asked).toHaveLength(2);
  });
});
