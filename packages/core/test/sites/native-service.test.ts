import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { LocalUiRoute } from '@suite/egress';
import type { OriginPort } from '@suite/rpc';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import { choosePorts, nativeFolders, type Argv, type NativeContext } from '#core/applets/sites/native/config';
import { runFolder } from '#core/applets/sites/native/folders';
import { mailpit } from '#core/applets/sites/native/mailpit';
import { postgres } from '#core/applets/sites/native/postgres';
import { createNativeService, pointsAt, type NativeServiceDeps } from '#core/applets/sites/native/service';
import {
  createNativeSupervisor,
  type NativeSupervisor,
  type NativeSupervisorDeps,
} from '#core/applets/sites/native/supervise';
import type { SpawnedProcess } from '#core/applets/sites/supervisor';
import type { InstalledRuntime } from '#core/runtimes/managed';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, NativeServiceRow } from '#core/store/types';

// WP 13.17a (local sites Phase 3 plan §3.3; SITES-17): native instances, shared by every site. The supervisor, with a
// fake spawner and clock: an empty data folder is initialised once, readiness waits for the port, a crash restarts with
// the sites backoff, Stop runs the kind's stop command and only then signals the group, quitting stops only what this
// session started, and a recorded instance is re-adopted only by a matching identity (a mismatch kills nothing). The
// service: its ports skip the sites' own, a site whose .env points at an instance starts it first, deleting data needs
// the id typed, and two starts of one instance make one instance.

const roots: string[] = [];
const temp = (): string => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'suite-native-')));
  roots.push(dir);
  return dir;
};

class FakeProcess implements SpawnedProcess {
  readonly exited: Promise<number | null>;
  exit!: (code: number | null) => void;
  constructor(
    readonly pid: number,
    readonly argv: Argv,
  ) {
    this.exited = new Promise((resolve) => {
      this.exit = resolve;
    });
  }
}

function contextFor(dataDir: string, id: 'postgres-18' | 'mailpit-1', port: number): NativeContext {
  const kind = id === 'postgres-18' ? 'postgres' : 'mailpit';
  return {
    id,
    kind,
    line: id === 'postgres-18' ? '18' : '1',
    version: id === 'postgres-18' ? '18.6' : '1.32.0',
    bin: path.join(dataDir, 'runtimes', kind, id === 'postgres-18' ? '18.6' : '1.32.0', 'bin', kind),
    ...nativeFolders(dataDir, id),
    port,
    uiPort: id === 'mailpit-1' ? 8025 : null,
    platform: 'linux',
  };
}

function supervisorHarness(options: { stopOnQuit?: boolean } = {}) {
  const store: AppStore = createMemoryStore();
  if (options.stopOnQuit !== undefined) store.settings.set('sites.stopOnQuit', options.stopOnQuit);
  const dataDir = temp();
  let pid = 4000;
  const h = {
    store,
    dataDir,
    spawned: [] as FakeProcess[],
    envs: [] as NodeJS.ProcessEnv[],
    ran: [] as Argv[],
    detached: [] as Argv[],
    stops: [] as { pid: number; graceMs: number }[],
    ready: { value: false },
    identity: { program: 'postgres', startedAt: new Date() },
    /** What a run command (initdb, pg_ctl stop) exits with; initdb also fills the data folder. */
    runCode: 0,
    exitOnStopCommand: true,
    supervisor: null as unknown as NativeSupervisor,
  };
  const deps: NativeSupervisorDeps = {
    store,
    spawn: (argv, options) => {
      h.envs.push(options.env);
      const child = new FakeProcess((pid += 1), argv);
      h.spawned.push(child);
      return Promise.resolve(child);
    },
    run: (argv) => {
      h.ran.push(argv);
      if (argv[0]?.endsWith('initdb')) writeFileSync(path.join(argv[2]!, 'PG_VERSION'), '18\n');
      if (argv.includes('stop') && h.exitOnStopCommand) h.spawned.at(-1)?.exit(0);
      return Promise.resolve(h.runCode);
    },
    detached: (argv) => {
      h.detached.push(argv);
    },
    stopTree: (stopped, graceMs) => {
      h.stops.push({ pid: stopped, graceMs });
      h.spawned.find((child) => child.pid === stopped)?.exit(null);
    },
    isAlive: () => true,
    identity: () => Promise.resolve({ ...h.identity }),
    answers: () => Promise.resolve(h.ready.value),
    changed: () => undefined,
    platform: 'linux',
  };
  h.supervisor = createNativeSupervisor(deps);
  return h;
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Lets the real file I/O the supervisor does (its folders and log) finish, until `check` holds. */
async function until(check: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500 && !check(); turn += 1) await new Promise((resolve) => setImmediate(resolve));
  if (!check()) throw new Error('timed out');
}

beforeEach(() => {
  // setImmediate stays real, so `until` can let file I/O finish while the clock is fake.
  vi.useFakeTimers({
    now: new Date('2026-10-27T12:00:00Z'),
    toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
  });
});
afterEach(() => {
  vi.useRealTimers();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('supervision', () => {
  it('initialises an empty data folder once, writes the config, and is running once the port answers', async () => {
    const h = supervisorHarness();
    const ctx = contextFor(h.dataDir, 'postgres-18', 5432);
    await h.supervisor.start(ctx, postgres);
    expect(h.ran.map((argv) => path.basename(argv[0]!))).toEqual(['initdb']);
    expect(readFileSync(path.join(ctx.data, 'pg_hba.conf'), 'utf8')).toContain(
      'host all all 127.0.0.1/32 trust',
    );
    expect(h.spawned[0]?.argv).toEqual(postgres.run(ctx));
    expect(h.supervisor.state('postgres-18')).toMatchObject({ state: 'starting', pid: h.spawned[0]?.pid });
    await advance(1000);
    expect(h.supervisor.state('postgres-18').state).toBe('starting');
    h.ready.value = true;
    await advance(500);
    expect(h.supervisor.state('postgres-18')).toMatchObject({ state: 'running', problem: null });
    expect(h.store.nativeServices.list()[0]).toMatchObject({ pid: h.spawned[0]?.pid, program: 'postgres' });
    expect(readFileSync(ctx.log, 'utf8')).toMatch(/— started \d\d:\d\d:\d\d · postgres-18 · port 5432 —/);

    await h.supervisor.stop('postgres-18');
    h.ready.value = false;
    await h.supervisor.start(ctx, postgres);
    // The data folder holds a cluster now: no second initdb.
    expect(h.ran.map((argv) => path.basename(argv[0]!))).toEqual(['initdb', 'pg_ctl']);
  });

  it('restarts a crash after the sites backoff', async () => {
    const h = supervisorHarness();
    const ctx = contextFor(h.dataDir, 'mailpit-1', 1025);
    h.ready.value = true;
    await h.supervisor.start(ctx, mailpit);
    await advance(300);
    h.spawned[0]?.exit(1);
    await advance(10);
    expect(h.supervisor.state('mailpit-1').state).toBe('starting');
    expect(h.spawned).toHaveLength(1);
    await advance(1000);
    await until(() => h.supervisor.state('mailpit-1').pid === h.spawned[1]?.pid);
    await advance(300);
    expect(h.supervisor.state('mailpit-1').state).toBe('running');
  });

  it('stops with the kind’s stop command, and signals the group only when that didn’t end it', async () => {
    const h = supervisorHarness();
    h.ready.value = true;
    const ctx = contextFor(h.dataDir, 'postgres-18', 5432);
    await h.supervisor.start(ctx, postgres);
    await advance(300);
    await h.supervisor.stop('postgres-18');
    expect(h.ran.at(-1)).toEqual(postgres.stop(ctx));
    expect(h.stops).toEqual([]);
    expect(h.supervisor.state('postgres-18')).toMatchObject({ state: 'stopped', pid: null });

    h.exitOnStopCommand = false;
    await h.supervisor.start(ctx, postgres);
    await advance(300);
    const stopping = h.supervisor.stop('postgres-18');
    // initdb, the first stop's pg_ctl, and this one's.
    await until(() => h.ran.length === 3);
    // The wait for its exit starts once the log is closed (real I/O), so the clock moves a second at a time.
    const asked = Date.now();
    for (let tick = 0; tick < 30 && h.stops.length === 0; tick += 1) {
      await advance(1000);
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(Date.now() - asked).toBeGreaterThanOrEqual(10_000);
    await advance(10);
    await stopping;
    expect(h.stops).toEqual([{ pid: h.spawned[1]?.pid, graceMs: 5000 }]);
  });

  it('records the identity of what it spawned before it is ready, so a core that dies meanwhile can re-adopt it', async () => {
    const h = supervisorHarness();
    const ctx = contextFor(h.dataDir, 'postgres-18', 5432);
    await h.supervisor.start(ctx, postgres);
    await until(() => h.store.nativeServices.list()[0]?.program === 'postgres');
    expect(h.supervisor.state('postgres-18').state).toBe('starting');
    expect(h.store.nativeServices.list()[0]).toMatchObject({
      pid: h.spawned[0]?.pid,
      startedAt: h.identity.startedAt.toISOString(),
    });
  });

  it('gives a kind only the environment it keeps: Mailpit never sees an MP_ variable', async () => {
    vi.stubEnv('MP_SMTP_RELAY_HOST', 'smtp.example.com');
    vi.stubEnv('MP_WEBHOOK_URL', 'https://example.com/hook');
    try {
      const h = supervisorHarness();
      h.ready.value = true;
      await h.supervisor.start(contextFor(h.dataDir, 'mailpit-1', 1025), mailpit);
      expect(h.envs).toHaveLength(1);
      expect(Object.keys(h.envs[0]!).filter((key) => key.startsWith('MP_'))).toEqual([]);
      expect(h.envs[0]!['PATH']).toBe(process.env['PATH']);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('a kind without a stop command is signalled as a group straight away', async () => {
    const h = supervisorHarness();
    h.ready.value = true;
    await h.supervisor.start(contextFor(h.dataDir, 'mailpit-1', 1025), mailpit);
    await advance(300);
    await h.supervisor.stop('mailpit-1');
    expect(h.stops).toEqual([{ pid: h.spawned[0]?.pid, graceMs: 5000 }]);
  });

  it('quitting stops only what this session started, detached', async () => {
    const h = supervisorHarness({ stopOnQuit: true });
    const adoptedCtx = contextFor(h.dataDir, 'mailpit-1', 1025);
    h.store.nativeServices.put(
      row('mailpit-1', { pid: 777, program: 'postgres', startedAt: h.identity.startedAt }),
    );
    await h.supervisor.adopt(() => ({ ctx: adoptedCtx, kind: mailpit }));
    const ctx = contextFor(h.dataDir, 'postgres-18', 5432);
    h.ready.value = true;
    await h.supervisor.start(ctx, postgres);
    await advance(300);
    h.supervisor.close();
    expect(h.detached).toEqual([postgres.stop(ctx)]);
    expect(h.stops).toEqual([]);
  });

  it('re-adopts a recorded instance whose identity matches; a mismatch kills nothing and clears the record', async () => {
    const h = supervisorHarness();
    const started = h.identity.startedAt;
    h.store.nativeServices.put(row('postgres-18', { pid: 901, program: 'postgres', startedAt: started }));
    h.store.nativeServices.put(row('mailpit-1', { pid: 902, program: 'mailpit', startedAt: started }));
    await h.supervisor.adopt((recorded) =>
      recorded.id === 'postgres-18'
        ? { ctx: contextFor(h.dataDir, 'postgres-18', 5432), kind: postgres }
        : { ctx: contextFor(h.dataDir, 'mailpit-1', 1025), kind: mailpit },
    );
    expect(h.supervisor.state('postgres-18')).toMatchObject({ state: 'running', pid: 901 });
    expect(h.supervisor.state('mailpit-1')).toMatchObject({ state: 'stopped', pid: null });
    const kept = h.store.nativeServices.list().find((r) => r.id === 'mailpit-1');
    expect(kept).toMatchObject({ pid: null, program: null, startedAt: null, port: 1025 });
    expect(h.stops).toEqual([]);
    expect(h.spawned).toEqual([]);
  });

  it('says whether a running instance runs a program inside a folder', async () => {
    const h = supervisorHarness();
    h.ready.value = true;
    const ctx = contextFor(h.dataDir, 'postgres-18', 5432);
    await h.supervisor.start(ctx, postgres);
    expect(h.supervisor.uses(path.join(h.dataDir, 'runtimes', 'postgres', '18.6'))).toBe(true);
    expect(h.supervisor.uses(path.join(h.dataDir, 'runtimes', 'postgres', '17.11'))).toBe(false);
    await h.supervisor.stop('postgres-18');
    expect(h.supervisor.uses(path.join(h.dataDir, 'runtimes', 'postgres', '18.6'))).toBe(false);
  });
});

function row(id: string, patch: Partial<Omit<NativeServiceRow, 'startedAt'>> & { startedAt?: Date } = {}) {
  const { startedAt, ...rest } = patch;
  const [kind, line] = id.split('-') as [NativeServiceRow['kind'], string];
  return {
    id,
    kind,
    line,
    version: kind === 'postgres' ? '18.6' : '1.32.0',
    port: kind === 'postgres' ? 5432 : 1025,
    uiPort: kind === 'mailpit' ? 8025 : null,
    uiTarget: null,
    pid: null,
    startedAt: startedAt?.toISOString() ?? null,
    program: null,
    stopRequested: false,
    createdAt: '2026-10-27T11:00:00.000Z',
    ...rest,
  } satisfies NativeServiceRow;
}

describe('ports', () => {
  const free = () => Promise.resolve(true);
  const settings = {
    'sites.basePort': 5400,
    'sites.routerPort': 8180,
    'sites.httpsPort': 8443,
    'sites.dnsPort': 15_353,
  };

  it('take the standard port when it is free', async () => {
    const elsewhere = { ...settings, 'sites.basePort': 8200 };
    expect(await choosePorts(postgres, elsewhere, new Set(), free)).toEqual({ port: 5432, uiPort: null });
    expect(await choosePorts(mailpit, elsewhere, new Set(), free)).toEqual({ port: 1025, uiPort: 8025 });
  });

  it('skip the base port’s range, the router, HTTPS and DNS ports, and ports already taken', async () => {
    // 5432 is inside 5400…6199, sites.basePort's range.
    expect(await choosePorts(postgres, settings, new Set(), free)).not.toEqual({ port: 5432, uiPort: null });
    const moved = await choosePorts(postgres, { ...settings, 'sites.basePort': 8200 }, new Set([5432]), free);
    expect(moved.port).toBe(5433);
    const crowded = {
      ...settings,
      'sites.basePort': 20_000,
      'sites.routerPort': 1025,
      'sites.httpsPort': 8025,
      'sites.dnsPort': 8026,
    };
    expect(await choosePorts(mailpit, crowded, new Set([1026]), free)).toEqual({ port: 1027, uiPort: 8027 });
  });

  it('skip a port something else holds', async () => {
    const busy = (port: number) => Promise.resolve(port !== 5432);
    expect((await choosePorts(postgres, { ...settings, 'sites.basePort': 8200 }, new Set(), busy)).port).toBe(
      5433,
    );
  });
});

describe('the service', () => {
  interface Fake {
    deps: NativeServiceDeps;
    starts: string[];
    stops: string[];
    approvals: string[];
    states: Map<string, 'stopped' | 'running'>;
  }

  function serviceHarness(env: Record<string, string> = {}): Fake {
    const store = createMemoryStore();
    store.settings.set('sites.basePort', 8200);
    const dataDir = temp();
    const site = store.sites.insert({
      name: 'shop',
      slug: 'shop',
      rootPath: path.join(dataDir, 'shop'),
      projectId: null,
      environmentKey: null,
      phpSetting: '',
      processes: {},
      branch: null,
    });
    void site;
    const f: Fake = {
      starts: [],
      stops: [],
      approvals: [],
      states: new Map(),
      deps: null as unknown as NativeServiceDeps,
    };
    const installed: InstalledRuntime[] = [
      {
        kind: 'postgres',
        version: '18.6',
        path: path.join(dataDir, 'runtimes', 'postgres', '18.6'),
        bin: path.join(dataDir, 'runtimes', 'postgres', '18.6', 'bin', 'postgres'),
      },
    ];
    const supervisor: NativeSupervisor = {
      start: (ctx) => {
        f.starts.push(`${ctx.id}:${ctx.port}`);
        f.states.set(ctx.id, 'running');
        return Promise.resolve();
      },
      stop: (id) => {
        f.stops.push(id);
        f.states.set(id, 'stopped');
        return Promise.resolve();
      },
      state: (id) => ({ state: f.states.get(id) ?? 'stopped', pid: null, problem: null }),
      adopt: () => Promise.resolve(),
      uses: () => false,
      close: () => undefined,
    };
    f.deps = {
      dataDir,
      platform: 'darwin',
      arch: 'arm64',
      store,
      supervisor,
      installed: () => Promise.resolve(installed),
      approve: (request) => {
        f.approvals.push(`${request.riskClass}:${request.target}`);
        return Promise.resolve();
      },
      probe: () => Promise.resolve(true),
      unread: () => Promise.resolve(null),
      s3Keys: {
        accessKeyId: () => null,
        ensure: () => Promise.reject(new Error('No S3 storage here')),
        secretKey: () => Promise.resolve(null),
      },
      siteEnv: () => Promise.resolve(env),
      changed: () => undefined,
    };
    return f;
  }

  const origin = {} as OriginPort;
  const signal = new AbortController().signal;

  it('lists an instance per kind and line, not installed until its runtime is', async () => {
    const f = serviceHarness();
    const list = await createNativeService(f.deps).list();
    expect(list.map((s) => [s.id, s.state, s.problem])).toEqual([
      ['mysql-8.4', 'notInstalled', 'serviceNotInstalled'],
      ['mariadb-11.8', 'notInstalled', null],
      ['postgres-17', 'notInstalled', 'serviceNotInstalled'],
      ['postgres-18', 'stopped', null],
      ['redis-9', 'notInstalled', null],
      ['mailpit-1', 'notInstalled', 'serviceNotInstalled'],
      ['s3-1', 'notInstalled', 'serviceNotInstalled'],
    ]);
    // B8: no .env lines for S3 storage before this computer has its pair: they would name no key.
    expect(list.find((s) => s.id === 's3-1')).toMatchObject({ port: 9000, uiPort: 9001, env: [] });
    const pg = list.find((s) => s.id === 'postgres-18');
    expect(pg).toMatchObject({ version: '18.6', available: true, port: 5432 });
    expect(pg?.env).toEqual([
      { key: 'DB_CONNECTION', value: 'pgsql' },
      { key: 'DB_HOST', value: '127.0.0.1' },
      { key: 'DB_PORT', value: '5432' },
      { key: 'DB_USERNAME', value: 'postgres' },
      { key: 'DB_PASSWORD', value: '' },
    ]);
  });

  it('has no MariaDB or Redis on a Mac, and no Redis on Windows: a site uses Compose for them there', async () => {
    const availability = async (platform: NodeJS.Platform, arch: NodeJS.Architecture) => {
      const f = serviceHarness();
      f.deps = { ...f.deps, platform, arch };
      const list = await createNativeService(f.deps).list();
      return Object.fromEntries(list.map((s) => [s.id, s.available]));
    };
    expect(await availability('darwin', 'arm64')).toMatchObject({
      'mysql-8.4': true,
      'mariadb-11.8': false,
      'redis-9': false,
      's3-1': true,
    });
    // B8: RustFS builds nothing for Intel Macs or Windows on Arm.
    expect(await availability('darwin', 'x64')).toMatchObject({ 's3-1': false });
    expect(await availability('win32', 'arm64')).toMatchObject({ 's3-1': false });
    expect(await availability('win32', 'x64')).toMatchObject({
      'mysql-8.4': true,
      'mariadb-11.8': true,
      'redis-9': false,
    });
    expect(await availability('linux', 'x64')).toMatchObject({
      'mysql-8.4': true,
      'mariadb-11.8': true,
      'redis-9': true,
    });
  });

  it('gives two lines started at once ports of their own', async () => {
    const f = serviceHarness();
    const listed = await f.deps.installed();
    f.deps.installed = () =>
      Promise.resolve([
        ...listed,
        {
          kind: 'postgres',
          version: '17.11',
          path: path.join(f.deps.dataDir, 'runtimes', 'postgres', '17.11'),
          bin: path.join(f.deps.dataDir, 'runtimes', 'postgres', '17.11', 'bin', 'postgres'),
        },
      ]);
    const service = createNativeService(f.deps);
    await Promise.all([
      service.start('postgres-17', origin, signal),
      service.start('postgres-18', origin, signal),
    ]);
    const ports = f.deps.store.nativeServices.list().map((row) => row.port);
    expect(ports).toHaveLength(2);
    expect(new Set(ports).size).toBe(2);
  });

  it('starts after the execute rung, on its kept port', async () => {
    const f = serviceHarness();
    const service = createNativeService(f.deps);
    await service.start('postgres-18', origin, signal);
    expect(f.approvals).toEqual(['execute:postgres-18']);
    expect(f.starts).toEqual(['postgres-18:5432']);
    expect(f.deps.store.nativeServices.list()).toEqual([
      expect.objectContaining({ id: 'postgres-18', port: 5432 }),
    ]);
  });

  // #886's follow-up: Mailpit's UI listens on a hidden port, new at each start, and the router serves the instance's kept
  // port in front of it while it is up. The unread count reads the hidden port, as only the core knows it.
  it('starts a web UI on a hidden port behind the router, and drops its route when it stops', async () => {
    const f = serviceHarness();
    const random = vi.spyOn(Math, 'random').mockReturnValue(0);
    onTestFinished(() => random.mockRestore());
    const bin = path.join(f.deps.dataDir, 'runtimes', 'mailpit', '1.32.0', 'mailpit');
    f.deps.installed = () =>
      Promise.resolve([{ kind: 'mailpit', version: '1.32.0', path: path.dirname(bin), bin }]);
    const contexts: NativeContext[] = [];
    const supervisor = f.deps.supervisor;
    f.deps.supervisor = {
      ...supervisor,
      start: (ctx, kind) => {
        contexts.push(ctx);
        return supervisor.start(ctx, kind);
      },
    };
    const routes: LocalUiRoute[][] = [];
    f.deps.uis = (next) => void routes.push(next);
    const read: number[] = [];
    f.deps.unread = (port) => {
      read.push(port);
      return Promise.resolve(3);
    };
    const service = createNativeService(f.deps);
    const view = await service.start('mailpit-1', origin, signal);
    expect(view).toMatchObject({ port: 1025, uiPort: 8025, unread: 3 });
    expect(contexts.map((ctx) => ctx.uiPort)).toEqual([49_152]);
    expect(f.deps.store.nativeServices.list()).toEqual([
      expect.objectContaining({ id: 'mailpit-1', uiPort: 8025, uiTarget: 49_152 }),
    ]);
    expect(routes.at(-1)).toEqual([{ id: 'native:mailpit-1', port: 8025, target: 49_152 }]);
    expect(read).toEqual([49_152]);
    await service.stop('mailpit-1');
    expect(routes.at(-1)).toEqual([]);
  });

  it('refuses an instance whose runtime isn’t installed', async () => {
    const f = serviceHarness();
    await expect(createNativeService(f.deps).start('mailpit-1', origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'serviceNotInstalled' },
    });
    expect(f.starts).toEqual([]);
  });

  it('makes one instance of two starts at once: one record, one port, one spawn', async () => {
    const f = serviceHarness();
    const service = createNativeService(f.deps);
    await Promise.all([
      service.start('postgres-18', origin, signal),
      service.start('postgres-18', origin, signal),
    ]);
    expect(f.starts).toEqual(['postgres-18:5432']);
    expect(f.deps.store.nativeServices.list()).toHaveLength(1);
  });

  it('starts the instance a site’s .env points at before the site', async () => {
    const f = serviceHarness({ DB_CONNECTION: 'pgsql', DB_HOST: '127.0.0.1', DB_PORT: '5432' });
    const service = createNativeService(f.deps);
    const [site] = f.deps.store.sites.list();
    await service.ensureFor(site!, origin, signal);
    expect(f.starts).toEqual(['postgres-18:5432']);
    expect(await service.usedBy(site!)).toEqual([
      { id: 'postgres-18', kind: 'postgres', state: 'running', port: 5432 },
    ]);
  });

  it('starts one instance for a DB_* triple MySQL and MariaDB both read, never a second on a port one holds', async () => {
    // Review of #355, item 1: DB_CONNECTION=mysql is MySQL's driver, and MariaDB's too.
    const f = serviceHarness({ DB_CONNECTION: 'mysql', DB_HOST: '127.0.0.1', DB_PORT: '3306' });
    const listed = await f.deps.installed();
    f.deps = { ...f.deps, platform: 'linux', arch: 'x64' };
    f.deps.installed = () =>
      Promise.resolve([
        ...listed,
        ...(['mysql', 'mariadb'] as const).map((kind) => {
          const version = kind === 'mysql' ? '8.4.13' : '11.8.9';
          const root = path.join(f.deps.dataDir, 'runtimes', kind, version);
          return {
            kind,
            version,
            path: root,
            bin: path.join(root, 'bin', kind === 'mysql' ? 'mysqld' : 'mariadbd'),
          };
        }),
      ]);
    const service = createNativeService(f.deps);
    const [site] = f.deps.store.sites.list();
    await service.ensureFor(site!, origin, signal);
    expect(f.starts).toEqual(['mysql-8.4:3306']);
    expect((await service.usedBy(site!)).map((used) => used.id)).toEqual(['mysql-8.4']);

    // MariaDB's driver picks MariaDB, which goes elsewhere than the port MySQL now holds.
    const maria = serviceHarness({ DB_CONNECTION: 'mariadb', DB_HOST: '127.0.0.1', DB_PORT: '3306' });
    const mariaDeps = maria.deps;
    maria.deps = { ...f.deps, siteEnv: (root) => mariaDeps.siteEnv(root), supervisor: mariaDeps.supervisor };
    const other = createNativeService(maria.deps);
    expect((await other.usedBy(site!)).map((used) => used.id)).toEqual([]);
  });

  it('leaves a site alone whose .env points elsewhere', async () => {
    const f = serviceHarness({ DB_CONNECTION: 'pgsql', DB_HOST: 'db.example.com', DB_PORT: '5432' });
    const service = createNativeService(f.deps);
    const [site] = f.deps.store.sites.list();
    await service.ensureFor(site!, origin, signal);
    expect(f.starts).toEqual([]);
  });

  it('takes this computer’s S3 secret key out of an S3 instance’s log before it reaches a window (B8)', async () => {
    const f = serviceHarness();
    const secret = 'SecretKey'.padEnd(40, '7');
    f.deps = { ...f.deps, s3Keys: { ...f.deps.s3Keys, secretKey: () => Promise.resolve(secret) } };
    const { log } = nativeFolders(f.deps.dataDir, 's3-1');
    mkdirSync(path.dirname(log), { recursive: true });
    writeFileSync(log, `RustFS Http API: http://127.0.0.1:9000\nkey=${secret}\n`);
    const read = await createNativeService(f.deps).logs('s3-1');
    expect(read.lines.join('\n')).not.toContain(secret);
    expect(read.lines[0]).toBe('RustFS Http API: http://127.0.0.1:9000');
  });

  it('deletes data only with the id typed, after the destructive rung; without data it keeps the folder', async () => {
    const f = serviceHarness();
    const service = createNativeService(f.deps);
    await service.start('postgres-18', origin, signal);
    const { dir, data } = nativeFolders(f.deps.dataDir, 'postgres-18');
    mkdirSync(data, { recursive: true });
    writeFileSync(path.join(data, 'PG_VERSION'), '18\n');
    await expect(service.remove('postgres-18', true, undefined, origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(service.remove('postgres-18', true, 'postgres-17', origin, signal)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    expect(existsSync(data)).toBe(true);
    await service.remove('postgres-18', false, undefined, origin, signal);
    expect(f.stops).toEqual(['postgres-18']);
    expect(existsSync(data)).toBe(true);
    expect(f.deps.store.nativeServices.list()).toEqual([]);
    await service.remove('postgres-18', true, 'postgres-18', origin, signal);
    expect(f.approvals).toContain('destructive:postgres-18');
    expect(existsSync(dir)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')(
    'removes the short run folder with the data, when the instance has one',
    async () => {
      // Review of #355, item 6: a data folder too deep for a socket path gets one under /tmp (folders.ts).
      const f = serviceHarness();
      const deep = path.join(f.deps.dataDir, 'd'.repeat(90));
      mkdirSync(deep, { recursive: true });
      f.deps = { ...f.deps, dataDir: deep };
      const service = createNativeService(f.deps);
      await service.start('postgres-18', origin, signal);
      const run = runFolder(
        nativeFolders(deep, 'postgres-18').run,
        process.platform,
        process.getuid!(),
        process.env,
      );
      expect(run.startsWith(deep)).toBe(false);
      mkdirSync(run, { recursive: true, mode: 0o700 });
      await service.remove('postgres-18', true, 'postgres-18', origin, signal);
      expect(existsSync(run)).toBe(false);
    },
  );
});

describe('which instance a site’s .env points at', () => {
  it('an S3 service: AWS_ENDPOINT on a loopback host and its port, over http (B8)', () => {
    expect(pointsAt('s3', { AWS_ENDPOINT: 'http://127.0.0.1:9000' }, 9000)).toBe(true);
    expect(pointsAt('s3', { AWS_ENDPOINT: 'http://localhost:9000/' }, 9000)).toBe(true);
    expect(pointsAt('s3', { AWS_ENDPOINT: 'http://127.0.0.1:9100' }, 9000)).toBe(false);
    expect(pointsAt('s3', { AWS_ENDPOINT: 'https://s3.eu-west-1.amazonaws.com' }, 9000)).toBe(false);
    expect(pointsAt('s3', { AWS_ENDPOINT: 'not a url' }, 9000)).toBe(false);
    expect(pointsAt('s3', {}, 9000)).toBe(false);
  });
});
