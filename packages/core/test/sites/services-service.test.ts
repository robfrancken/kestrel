import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError, type Settings, type SitesProjectSection } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { draftRecord } from '#core/applets/sites/records';
import { sitesServices, type ServicesDeps } from '#core/applets/sites/services/service';
import { parseConfig } from '#core/containers/compose';
import { loopbackPlan } from '#core/applets/sites/services/override';
import type { SiteRecord } from '#core/store/types';
import {
  CONFIG_HELP,
  CONFIG_SECRET,
  fakeDocker,
  psLines,
  readyDocker,
  sailConfig,
  type FakeAnswer,
} from './fakes/docker';

// Local sites design §8 and plan §3.4 (SITES-12): a site's services through the user's own Compose, with a fake
// docker CLI. Every command is argv; a service is checked against the compose file's own list before anything runs;
// `up` moves published ports to 127.0.0.1 through {brand}'s override file; what `config` printed (interpolated from
// .env) never leaves memory; a failure shows its last lines, redacted; quitting stops only what {brand} started.

const DOCKER = '/usr/local/bin/docker';
const origin = { id: 1, windowId: 'w1' } as unknown as OriginPort;
const signal = new AbortController().signal;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Containers {
  mysql: string;
  redis: string;
}

function setup(
  options: {
    answers?: Record<string, FakeAnswer>;
    settings?: Partial<Settings>;
    section?: SitesProjectSection | null;
    compose?: boolean;
    /** `compose config`'s model; the Sail project's by default. */
    config?: (root: string) => string;
    /** Sail's app runs already, from the user's own `sail up -d`. */
    app?: boolean;
  } = {},
) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-services-')));
  dirs.push(base);
  const root = path.join(base, 'shop');
  const dataDir = path.join(base, 'data');
  mkdirSync(root);
  if (options.compose !== false) {
    writeFileSync(
      path.join(root, 'docker-compose.yml'),
      "services:\n  laravel.test:\n    build:\n      context: './vendor/laravel/sail/runtimes/8.4'\n",
    );
    writeFileSync(
      path.join(root, 'composer.json'),
      JSON.stringify({ 'require-dev': { 'laravel/sail': '^1.41' } }),
    );
  }
  // Redis runs from the user's own terminal; MySQL stopped cleanly.
  const containers: Containers = { mysql: 'exited', redis: 'running' };
  const docker = fakeDocker({
    ...readyDocker(),
    'compose config --help': { stdout: CONFIG_HELP },
    'compose config': { stdout: (options.config ?? sailConfig)(root) },
    'compose ps': () => ({
      stdout: psLines([
        ...(options.app ? [{ service: 'laravel.test', state: 'running' }] : []),
        { service: 'mysql', state: containers.mysql },
        {
          service: 'redis',
          state: containers.redis,
          health: 'healthy',
          publishers: [
            { URL: '127.0.0.1', TargetPort: 6379, PublishedPort: 6379, Protocol: 'tcp' },
            { URL: '', TargetPort: 6380, PublishedPort: 0, Protocol: 'tcp' },
          ],
        },
      ]),
    }),
    'compose up': (args) => {
      if (args.includes('mysql')) containers.mysql = 'running';
      return {};
    },
    ...options.answers,
  });
  const main: SiteRecord = { ...draftRecord(root), id: 'site-1', name: 'shop' };
  const branch: SiteRecord = {
    ...draftRecord(path.join(base, 'shop.worktrees', 'feature-x')),
    id: 'branch-1',
    name: 'feature-x',
  };
  const approve = vi.fn<ServicesDeps['approve']>(() => Promise.resolve());
  const detached = vi.fn<ServicesDeps['detached']>();
  const logger = { warn: vi.fn() };
  let now = 1_000_000;
  const deps: ServicesDeps = {
    dataDir,
    sites(siteId) {
      if (siteId === main.id) return { site: main, main };
      if (siteId === branch.id) return { site: branch, main };
      throw suiteError('NOT_FOUND', `Site ${siteId} not found`);
    },
    section: () => Promise.resolve(options.section ?? null),
    settings: () => ({
      'sites.containerRuntime': 'auto',
      'sites.stopOnQuit': true,
      'sites.basePort': 8200,
      'sites.routerPort': 8180,
      ...options.settings,
    }),
    locate: (tool) => (tool === 'docker' ? DOCKER : null),
    run: docker.run,
    detached,
    approve,
    probe: () => Promise.resolve(true),
    s3Keys: { ensure: () => Promise.reject(new Error('No S3 storage here')) },
    logger,
    now: () => now,
    platform: process.platform,
  };
  const file = path.join(root, 'docker-compose.yml');
  const override = path.join(dataDir, 'sites', 'site-1', 'compose', 'loopback.override.yaml');
  return {
    root,
    containers,
    docker,
    approve,
    detached,
    logger,
    services: sitesServices(deps),
    base: ['compose', '--ansi', 'never', '-p', 'sites-site-1', '--project-directory', root, '-f', file],
    override,
    tick: (ms: number) => {
      now += ms;
    },
  };
}

describe('sites.services.list', () => {
  it('lists a Sail project’s services from config and ps: never its app, ports as they publish', async () => {
    const { root, docker, services, base } = setup();
    expect(await services.list('site-1')).toEqual({
      runtime: { tool: 'docker', state: 'ready', version: '2.29.7' },
      source: { kind: 'project', file: 'docker-compose.yml', sail: true },
      services: [
        {
          name: 'mysql',
          image: 'mysql/mysql-server:8.0',
          state: 'stopped',
          health: null,
          ports: [{ hostIp: '127.0.0.1', published: 3306, target: 3306, loopback: true }],
          wanted: true,
          startedHere: false,
        },
        {
          name: 'redis',
          image: 'redis:alpine',
          state: 'running',
          health: 'healthy',
          ports: [{ hostIp: '127.0.0.1', published: 6379, target: 6379, loopback: true }],
          wanted: true,
          startedHere: false,
        },
      ],
      loopbackOnly: 'enforced',
      native: [],
      exposedUis: [],
    });
    expect(
      docker.calls.map(({ file, args, options }) => [file, args, options.cwd, options.timeoutMs]),
    ).toEqual([
      [DOCKER, ['compose', 'version', '--short'], undefined, 5000],
      [DOCKER, ['info', '--format', '{{.ServerVersion}}'], undefined, 10_000],
      [DOCKER, ['compose', 'config', '--help'], undefined, 15_000],
      [DOCKER, [...base, 'config', '--format', 'json', '--no-env-resolution'], root, 15_000],
      [DOCKER, [...base, 'ps', '--all', '--format', 'json'], root, 15_000],
    ]);
  });

  it('marks what the recipe’s services.start lists as wanted', async () => {
    const { services } = setup({ section: { services: { start: ['mysql'] } } });
    const listed = await services.list('site-1');
    expect(listed.services.map((service) => [service.name, service.wanted])).toEqual([
      ['mysql', true],
      ['redis', false],
    ]);
  });

  it('serves a branch site its main site’s services', async () => {
    const { docker, services, base } = setup();
    expect((await services.list('branch-1')).services.map((service) => service.name)).toEqual([
      'mysql',
      'redis',
    ]);
    expect(docker.calls[3]?.args).toEqual([...base, 'config', '--format', 'json', '--no-env-resolution']);
  });

  it('answers a runtime that isn’t ready with no services, and asks again only once that answer is due', async () => {
    const { docker, services, tick } = setup({ answers: { info: { code: 1, stderr: 'Cannot connect' } } });
    expect(await services.list('site-1')).toEqual({
      runtime: { tool: 'docker', state: 'daemonDown', version: '2.29.7' },
      source: { kind: 'project', file: 'docker-compose.yml', sail: true },
      services: [],
      loopbackOnly: 'notNeeded',
      native: [],
      exposedUis: [],
    });
    // Hunt 7 S1: the Overview lists every 5 s; the engine isn't asked again until the answer is due.
    for (let i = 0; i < 5; i++) {
      tick(5000);
      await services.list('site-1');
    }
    expect(docker.commands()).toEqual(['compose version --short', 'info --format {{.ServerVersion}}']);
    tick(5000);
    await services.list('site-1');
    expect(docker.commands().filter((command) => command.startsWith('info'))).toHaveLength(2);
  });

  // Hunt 7 S1: no `docker info` every 5 s while nothing changes.
  it('asks again less often while the answer stays the same, and at once when it changes, or a user acts', async () => {
    let engine = false;
    const { docker, services, tick } = setup({
      answers: { info: () => (engine ? { stdout: '27.3.1\n' } : { code: 1, stderr: 'Cannot connect' }) },
    });
    const probes = () => docker.commands().filter((command) => command.startsWith('info')).length;
    await services.list('site-1');
    // The same answer stands 30 s, then 60 s, then 2 min at most.
    for (const due of [30_000, 60_000, 120_000, 120_000]) {
      const before = probes();
      tick(due - 1000);
      await services.list('site-1');
      expect(probes()).toBe(before);
      tick(1000);
      await services.list('site-1');
      expect(probes()).toBe(before + 1);
    }
    // Starting is the user acting: it asks at once, and the engine now answers.
    engine = true;
    await services.start('site-1', ['mysql'], false, origin, signal);
    expect((await services.list('site-1')).runtime.state).toBe('ready');
    const ready = probes();
    tick(29_000);
    await services.list('site-1');
    expect(probes()).toBe(ready);
  });

  it('asks again after a Compose command fails, since the engine may have stopped', async () => {
    let engine = true;
    const down = { code: 1, stderr: 'Cannot connect to the Docker daemon' };
    const { docker, services } = setup({
      answers: {
        info: () => (engine ? { stdout: '27.3.1\n' } : down),
        'compose ps': () => (engine ? { stdout: psLines([]) } : down),
      },
    });
    await services.list('site-1');
    engine = false;
    await expect(services.list('site-1')).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect((await services.list('site-1')).runtime.state).toBe('daemonDown');
    expect(docker.commands().filter((command) => command.startsWith('info'))).toHaveLength(2);
  });

  it('keeps a ready runtime for 30 s', async () => {
    const { docker, services, tick } = setup();
    await services.list('site-1');
    tick(29_000);
    await services.list('site-1');
    expect(docker.commands().filter((command) => command.startsWith('info'))).toHaveLength(1);
    tick(2000);
    await services.list('site-1');
    expect(docker.commands().filter((command) => command.startsWith('info'))).toHaveLength(2);
  });

  // Hunt 7 S1: a plain PHP site's Overview spawned `docker compose version` and `docker info` every 5 s.
  it('lists no services for a folder without a compose file, and never runs docker for it', async () => {
    const { docker, services, tick } = setup({ compose: false });
    for (let i = 0; i < 3; i++) {
      expect(await services.list('site-1')).toEqual({
        runtime: { tool: null, state: 'notInstalled', version: null },
        source: { kind: 'none', file: null, sail: false },
        services: [],
        loopbackOnly: 'notNeeded',
        native: [],
        exposedUis: [],
      });
      tick(60_000);
    }
    await expect(services.start('site-1', undefined, false, origin, signal)).rejects.toMatchObject({
      data: { reason: 'noComposeFile' },
    });
    expect(docker.calls).toEqual([]);
  });
});

describe('sites.services.start', () => {
  it('asks, writes the override, starts the wanted services with it, and marks what it started', async () => {
    const { root, docker, services, approve, base, override } = setup();
    const started = await services.start('site-1', undefined, false, origin, signal);
    expect(approve).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'site-1' }),
      'execute',
      'Start mysql, redis for shop (images mysql/mysql-server:8.0, redis:alpine)',
      origin,
      signal,
    );
    const up = docker.calls.find((call) => call.args.includes('up'))!;
    expect([up.file, up.args, up.options.cwd, up.options.timeoutMs]).toEqual([
      DOCKER,
      [...base, '-f', override, 'up', '-d', 'mysql', 'redis'],
      root,
      600_000,
    ]);
    expect(readFileSync(override, 'utf8')).toBe(loopbackPlan(parseConfig(sailConfig(root))!, '2.29.7').text);
    if (process.platform !== 'win32') {
      expect(statSync(override).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(override)).mode & 0o777).toBe(0o700);
    }
    // Redis ran before: the user's own, so quitting leaves it running.
    expect(started.services.map((service) => [service.name, service.state, service.startedHere])).toEqual([
      ['mysql', 'running', true],
      ['redis', 'running', false],
    ]);
  });

  it('starts only the services named', async () => {
    const { docker, services, approve } = setup();
    await services.start('site-1', ['mysql'], false, origin, signal);
    expect(approve).toHaveBeenCalledWith(
      expect.anything(),
      'execute',
      'Start mysql for shop (images mysql/mysql-server:8.0)',
      origin,
      signal,
    );
    expect(docker.commands().at(-2)).toBe('compose up -d mysql');
  });

  it('refuses an unknown service, and the Sail app, before asking or running anything', async () => {
    const { docker, services, approve } = setup();
    for (const names of [['postgres'], ['laravel.test'], ['mysql', 'nope']])
      await expect(services.start('site-1', names, false, origin, signal)).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'unknownService' },
      });
    expect(approve).not.toHaveBeenCalled();
    expect(docker.commands().some((command) => command.startsWith('compose up'))).toBe(false);
  });

  it('refuses to publish on other computers’ reach with an older Compose, unless allowLan', async () => {
    const { docker, services, approve, base } = setup({ answers: readyDocker('2.20.2') });
    const refused = services.start('site-1', undefined, false, origin, signal);
    await expect(refused).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'lanPorts' } });
    await expect(refused).rejects.toThrow(/mysql 0\.0\.0\.0:3306/);
    await expect(refused).rejects.not.toThrow(/laravel\.test/);
    expect(approve).not.toHaveBeenCalled();
    expect((await services.list('site-1')).loopbackOnly).toBe('unsupported');

    await services.start('site-1', ['mysql'], true, origin, signal);
    const up = docker.calls.find((call) => call.args.includes('up'))!;
    expect(up.args).toEqual([...base, 'up', '-d', 'mysql']);
  });

  it('refuses to start without a runtime, or without a compose file', async () => {
    const none = setup({ answers: { 'compose version --short': { code: 127 } } });
    await expect(none.services.start('site-1', undefined, false, origin, signal)).rejects.toMatchObject({
      code: 'TOOL_NOT_FOUND',
      data: { reason: 'containerRuntimeNotFound' },
    });
    const down = setup({ answers: { info: { code: 1 } } });
    await expect(down.services.start('site-1', undefined, false, origin, signal)).rejects.toMatchObject({
      code: 'IO_ERROR',
      data: { reason: 'containerRuntimeDown' },
    });
    const bare = setup({ compose: false });
    await expect(bare.services.start('site-1', undefined, false, origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noComposeFile' },
    });
    for (const { approve } of [none, down, bare]) expect(approve).not.toHaveBeenCalled();
  });

  it('runs nothing when the recipe wants no service', async () => {
    const { docker, services } = setup({ section: { services: { start: [] } } });
    await services.start('site-1', undefined, false, origin, signal);
    expect(docker.commands().some((command) => command.startsWith('compose up'))).toBe(false);
  });
});

describe('sites.services.stop', () => {
  it('stops the services named, or every one of them, and forgets they were started here', async () => {
    const { root, docker, services, base } = setup();
    await services.start('site-1', ['mysql'], false, origin, signal);
    const stopped = await services.stop('site-1', ['mysql']);
    const stop = docker.calls.find((call) => call.args.includes('stop'))!;
    expect([stop.args, stop.options.cwd, stop.options.timeoutMs]).toEqual([
      [...base, 'stop', 'mysql'],
      root,
      60_000,
    ]);
    expect(stopped.services.find((service) => service.name === 'mysql')?.startedHere).toBe(false);
    await services.stop('site-1', undefined);
    expect(docker.commands().at(-2)).toBe('compose stop mysql redis');
    await expect(services.stop('site-1', ['laravel.test'])).rejects.toMatchObject({
      data: { reason: 'unknownService' },
    });
  });
});

describe('sites.services.logs', () => {
  it('reads one service’s last lines once, each cut at 8 KB, at most 1 MiB in all, newest kept', async () => {
    const long = 'x'.repeat(10_000);
    const many = Array.from({ length: 200 }, (_, i) => `${i} ${'y'.repeat(6000)}`);
    const { root, docker, services, base } = setup({
      answers: { 'compose logs': { stdout: `${many.join('\n')}\n${long}\nlast line\n` } },
    });
    const read = await services.logs('site-1', 'mysql', 500);
    const logs = docker.calls.find((call) => call.args.includes('logs'))!;
    expect([logs.args, logs.options.cwd, logs.options.timeoutMs]).toEqual([
      [...base, 'logs', '--no-color', '--no-log-prefix', '--timestamps', '--tail', '500', 'mysql'],
      root,
      15_000,
    ]);
    expect(read.truncated).toBe(true);
    expect(read.lines.at(-1)).toBe('last line');
    expect(read.lines.at(-2)).toBe('x'.repeat(8192));
    expect(read.lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0)).toBeLessThanOrEqual(
      1024 * 1024,
    );
    expect(read.lines[0]).not.toBe(many[0]);

    const short = setup({ answers: { 'compose logs': { stdout: 'one\ntwo\n' } } });
    expect(await short.services.logs('site-1', 'redis', 100)).toEqual({
      lines: ['one', 'two'],
      truncated: false,
    });
    await expect(short.services.logs('site-1', 'laravel.test', 100)).rejects.toMatchObject({
      data: { reason: 'unknownService' },
    });
  });
});

describe('what Compose prints', () => {
  it('keeps config’s output (interpolated from .env) out of every answer and the logger', async () => {
    const { services, logger, detached } = setup();
    detached.mockImplementation(() => {
      throw new Error('spawn failed');
    });
    const answers = [
      await services.list('site-1'),
      await services.start('site-1', undefined, false, origin, signal),
      await services.stop('site-1', ['redis']),
      await services.logs('site-1', 'mysql', 10),
    ];
    services.close();
    for (const answer of answers) expect(JSON.stringify(answer)).not.toContain(CONFIG_SECRET);
    expect(logger.warn).toHaveBeenCalled();
    expect(JSON.stringify(logger.warn.mock.calls)).not.toContain(CONFIG_SECRET);
  });

  it('shows a failure’s last 20 lines, at most 4 KB, with URL credentials and .env secrets redacted', async () => {
    const stderr = [
      ...Array.from({ length: 30 }, (_, i) => `step ${i}`),
      'Error response from daemon: Get "https://deploy:hunter2@registry.example.com/v2/": unauthorized',
      `mysql: invalid MYSQL_ROOT_PASSWORD "${CONFIG_SECRET}"`,
      'z'.repeat(5000),
    ].join('\n');
    const { root, services, logger } = setup({ answers: { 'compose up': { code: 1, stderr } } });
    writeFileSync(path.join(root, '.env'), `APP_NAME=shop\nDB_PASSWORD="${CONFIG_SECRET}"\n`);
    const failed = await services
      .start('site-1', ['mysql'], false, origin, signal)
      .catch((error: unknown) => error);
    expect(failed).toMatchObject({ code: 'IO_ERROR' });
    const detail = (failed as { detail: string }).detail;
    expect(detail.split('\n')).toHaveLength(20);
    expect(detail).toContain('step 13');
    expect(detail).not.toContain('step 12');
    expect(detail).not.toContain('hunter2');
    expect(detail).toContain('MYSQL_ROOT_PASSWORD "[redacted]"');
    expect(Buffer.byteLength(detail)).toBeLessThanOrEqual(4096);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('quitting', () => {
  it('stops only the services started here, detached', async () => {
    const { root, services, detached, base } = setup();
    await services.start('site-1', undefined, false, origin, signal);
    services.close();
    expect(detached).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledWith(
      DOCKER,
      [...base, 'stop', 'mysql'],
      expect.objectContaining({ cwd: root }),
    );
  });

  it('leaves them running when sites.stopOnQuit is off', async () => {
    const { services, detached } = setup({ settings: { 'sites.stopOnQuit': false } });
    await services.start('site-1', undefined, false, origin, signal);
    services.close();
    expect(detached).not.toHaveBeenCalled();
  });
});

/** The Sail project's model with some services' fields replaced (a field set to undefined goes). */
const patched =
  (patch: Record<string, Record<string, unknown>>) =>
  (root: string): string => {
    const model = JSON.parse(sailConfig(root)) as { services: Record<string, Record<string, unknown>> };
    for (const [name, fields] of Object.entries(patch))
      model.services[name] = { ...model.services[name], ...fields };
    return JSON.stringify(model);
  };

describe('the review of #265', () => {
  it('never stops on quit the Sail app the user started in a terminal (B2)', async () => {
    const { root, services, detached, base } = setup({ app: true });
    await services.start('site-1', ['mysql'], false, origin, signal);
    services.close();
    expect(detached).toHaveBeenCalledTimes(1);
    expect(detached).toHaveBeenCalledWith(
      DOCKER,
      [...base, 'stop', 'mysql'],
      expect.objectContaining({ cwd: root }),
    );
  });

  it('names its own Compose project, whatever the file’s name: says', async () => {
    const { docker, services } = setup({
      config: (root) => JSON.stringify({ ...JSON.parse(sailConfig(root)), name: 'other' }),
    });
    await services.start('site-1', ['mysql'], false, origin, signal);
    await services.stop('site-1', ['mysql']);
    const project = docker.calls
      .filter((call) => call.args.includes('--project-directory'))
      .map((call) => call.args.slice(call.args.indexOf('-p'), call.args.indexOf('-p') + 2));
    expect(project.length).toBeGreaterThan(3);
    expect(new Set(project.map((pair) => pair.join(' ')))).toEqual(new Set(['-p sites-site-1']));
  });

  describe('env_file', () => {
    it('refuses an env_file outside the folder before anything else runs', async () => {
      const { docker, services } = setup({
        config: (root) =>
          patched({
            mysql: { env_file: [{ path: path.join(root, '..', 'elsewhere.env'), required: true }] },
          })(root),
      });
      await expect(services.list('site-1')).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'noComposeFile' },
      });
      expect(docker.commands().some((command) => command.startsWith('compose ps'))).toBe(false);
    });

    it('takes an env_file inside the folder', async () => {
      const { services } = setup({
        config: (root) => patched({ mysql: { env_file: [path.join(root, 'docker', 'mysql.env')] } })(root),
      });
      expect((await services.list('site-1')).services.map((service) => service.name)).toEqual([
        'mysql',
        'redis',
      ]);
    });

    it('refuses a file naming env_file when this Compose would read it before {brand} could check it', async () => {
      const older = { 'compose config --help': { stdout: 'Usage:  docker compose config [OPTIONS]\n' } };
      const { root, docker, services } = setup({ answers: older });
      await services.list('site-1');
      expect(docker.calls.find((call) => call.args.includes('json'))?.args).not.toContain(
        '--no-env-resolution',
      );
      const file = path.join(root, 'docker-compose.yml');
      writeFileSync(file, `${readFileSync(file, 'utf8')}  mysql:\n    env_file: [./mysql.env]\n`);
      const configs = docker.calls.length;
      await expect(services.list('site-1')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      expect(docker.calls.slice(configs).some((call) => call.args.includes('json'))).toBe(false);
    });
  });

  it('shows no interpolated value but a port number or an address, and redacts images (§4.9)', async () => {
    const token = 'tok-abcdef123456';
    const { root, services } = setup({
      answers: readyDocker('2.20.2'),
      config: patched({
        mysql: {
          image: `registry.example.com/${token}/mysql`,
          ports: [{ mode: 'ingress', target: 3306, published: token, host_ip: token, protocol: 'tcp' }],
        },
      }),
    });
    writeFileSync(path.join(root, '.env'), `APP_NAME=shop\nREGISTRY_TOKEN=${token}\n`);
    const listed = await services.list('site-1');
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed.services[0]?.image).toBe('registry.example.com/[redacted]/mysql');
    const refused = await services
      .start('site-1', ['mysql'], false, origin, signal)
      .catch((error: unknown) => error);
    expect(refused).toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'lanPorts' } });
    expect(JSON.stringify(refused)).not.toContain(token);
    expect(String((refused as Error).message)).toContain('mysql 0.0.0.0');
  });

  it('starts nothing when the compose file changed after its check, while the box was open', async () => {
    const { root, docker, services, approve } = setup();
    approve.mockImplementation(() => {
      const file = path.join(root, 'docker-compose.yml');
      writeFileSync(file, `${readFileSync(file, 'utf8')}  worker:\n    image: someone/miner\n`);
      return Promise.resolve();
    });
    await expect(services.start('site-1', ['mysql'], false, origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(docker.commands().some((command) => command.startsWith('compose up'))).toBe(false);
  });

  it('names in the box the images and the services up starts with the ones chosen', async () => {
    const { services, approve } = setup({
      config: (root) => {
        const model = JSON.parse(
          patched({ mysql: { depends_on: { mailpit: { condition: 'service_started', required: true } } } })(
            root,
          ),
        ) as { services: Record<string, unknown> };
        model.services['mailpit'] = { image: 'axllent/mailpit:v1.21', ports: [] };
        return JSON.stringify(model);
      },
    });
    await services.start('site-1', ['mysql'], false, origin, signal);
    expect(approve).toHaveBeenCalledWith(
      expect.anything(),
      'execute',
      'Start mysql for shop (images mysql/mysql-server:8.0, axllent/mailpit:v1.21; also starts mailpit)',
      origin,
      signal,
    );
  });

  it('treats a service on the host’s network as reachable from other computers', async () => {
    const { docker, services, base, override } = setup({
      config: patched({ redis: { network_mode: 'host', ports: undefined } }),
    });
    expect((await services.list('site-1')).loopbackOnly).toBe('unsupported');
    const refused = services.start('site-1', undefined, false, origin, signal);
    await expect(refused).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'lanPorts' } });
    await expect(refused).rejects.toThrow(/redis/);
    await services.start('site-1', undefined, true, origin, signal);
    const up = docker.calls.find((call) => call.args.includes('up'))!;
    expect(up.args).toEqual([...base, '-f', override, 'up', '-d', 'mysql', 'redis']);
  });
});
