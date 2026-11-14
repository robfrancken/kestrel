import { mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { suiteError } from '@suite/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Command } from '#core/applets/sites/argv';
import {
  createSupervisor,
  type LaunchPlan,
  type SpawnedProcess,
  type Supervisor,
  type SupervisorDeps,
} from '#core/applets/sites/supervisor';
import { createMemoryStore } from '#core/store/memory';
import type { AppStore, SiteProcessRow } from '#core/store/types';

// Local sites design §5.3 and §5.4 (SITES-3, SITES-5): the supervisor with a fake spawner and a fake clock: readiness,
// a busy port, crashes and their backoff, the crash loop, Stop's grace, quit and re-adoption.

class FakeProcess implements SpawnedProcess {
  readonly exited: Promise<number | null>;
  exit!: (code: number | null) => void;
  constructor(
    readonly pid: number,
    readonly command: Command,
    readonly options: { cwd: string; env: NodeJS.ProcessEnv },
  ) {
    this.exited = new Promise((resolve) => {
      this.exit = resolve;
    });
  }
}

interface Harness {
  store: AppStore;
  siteId: string;
  root: string;
  supervisor: Supervisor;
  spawned: FakeProcess[];
  notes: string[];
  stops: { pid: number; graceMs: number }[];
  changed: number;
  loops: string[];
  alive: Set<number>;
  /** Whether the port answers (readiness). */
  ready: { value: boolean };
  /** Ports the probe says are busy. */
  busy: Set<number>;
  /** A stopped process exits at once unless this is false. */
  exitOnStop: { value: boolean };
  plan: Partial<LaunchPlan> & { error?: Error };
  /** What a pid's identity reads as: change the program to play a recycled pid. */
  identity: { program: string; startedAt: Date };
}

let roots: string[] = [];

function harness(settings: Partial<Record<'sites.autoRestart' | 'sites.stopOnQuit', boolean>> = {}): Harness {
  const store = createMemoryStore();
  for (const [key, value] of Object.entries(settings)) store.settings.set(key as 'sites.autoRestart', value);
  const root = mkdtempSync(path.join(tmpdir(), 'suite-sites-supervisor-'));
  roots.push(root);
  const site = store.sites.insert({
    name: 'shop',
    slug: 'shop',
    rootPath: root,
    projectId: null,
    environmentKey: null,
    phpSetting: '',
    processes: {},
    branch: null,
  });
  const h = {
    store,
    siteId: site.id,
    root,
    spawned: [],
    notes: [],
    stops: [],
    changed: 0,
    loops: [],
    alive: new Set<number>(),
    ready: { value: false },
    busy: new Set<number>(),
    exitOnStop: { value: true },
    identity: { program: '/usr/bin/php', startedAt: new Date() },
    plan: {},
  } as unknown as Harness;
  let pid = 1000;
  const deps: SupervisorDeps = {
    store,
    logs: {
      open: () => Promise.resolve({ fd: 42, close: () => Promise.resolve() } as unknown as FileHandle),
      note: (_siteId, key, text) => {
        h.notes.push(`${key}: ${text}`);
        return Promise.resolve();
      },
      track: () => undefined,
      poke: () => Promise.resolve(),
      pathOf: (siteId, key) => `/data/sites/${siteId}/logs/${key}.log`,
    },
    plan: () => {
      if (h.plan.error) return Promise.reject(h.plan.error);
      return Promise.resolve({
        argv: ['/usr/bin/php', '-S', '127.0.0.1:{port}', '-t', 'public'],
        baseEnv: { PATH: '/usr/bin' },
        env: { PORT: '{port}' },
        cwd: root,
        preferredPort: 8200,
        readiness: 'port',
        readyWithinMs: 30_000,
        runtime: 'PHP 8.4.3',
        ...h.plan,
      });
    },
    spawn: (command, options) => {
      const child = new FakeProcess((pid += 1), command, options);
      h.spawned.push(child);
      h.alive.add(child.pid);
      return Promise.resolve(child);
    },
    stopTree: (stopped, graceMs) => {
      h.stops.push({ pid: stopped, graceMs });
      if (!h.exitOnStop.value) return;
      h.alive.delete(stopped);
      h.spawned.find((child) => child.pid === stopped)?.exit(null);
    },
    isAlive: (checked) => h.alive.has(checked),
    probe: (port) => Promise.resolve(!h.busy.has(port)),
    answers: () => Promise.resolve(h.ready.value),
    identity: () => Promise.resolve({ ...h.identity }),
    identityNow: () => ({ ...h.identity }),
    changed: () => void (h.changed += 1),
    crashLoop: (_siteId, key) => void h.loops.push(key),
    platform: 'darwin',
  };
  h.supervisor = createSupervisor(deps);
  return h;
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const state = (h: Harness, key = 'web') => h.supervisor.runtime(h.siteId, key);
const rows = (h: Harness): SiteProcessRow[] => h.store.siteProcesses.list();

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-21T12:00:00Z') });
});

afterEach(() => {
  vi.useRealTimers();
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

describe('supervisor', () => {
  it('spawns on the preferred port, marks the log, and is running once the port answers', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web']);
    const [child] = h.spawned;
    expect(child?.command).toEqual({
      command: '/usr/bin/php',
      args: ['-S', '127.0.0.1:8200', '-t', 'public'],
      verbatim: false,
    });
    expect(child?.options).toMatchObject({ cwd: h.root, env: { PATH: '/usr/bin', PORT: '8200' } });
    expect(h.notes).toEqual([
      expect.stringMatching(/^web: — started \d\d:\d\d:\d\d · PHP 8\.4\.3 · port 8200 —$/),
    ]);
    expect(state(h)).toMatchObject({ state: 'starting', pid: child?.pid, port: 8200, restarts: 0 });
    expect(rows(h)).toEqual([expect.objectContaining({ pid: child?.pid, port: 8200, program: '' })]);

    h.ready.value = true;
    await advance(250);
    expect(state(h)).toMatchObject({ state: 'running', problem: null });
    expect(rows(h)[0]?.program).toBe('/usr/bin/php');
  });

  it('moves a busy port to the next free one, and says so in the log', async () => {
    const h = harness();
    h.busy.add(8200);
    await h.supervisor.start(h.siteId, ['web']);
    expect(state(h)?.port).toBe(8201);
    expect(h.notes[0]).toMatch(/port 8201 \(8200 was busy\) —$/);
  });

  it('never gives two processes the same port', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web', 'vite']);
    expect([state(h, 'web')?.port, state(h, 'vite')?.port].sort()).toEqual([8200, 8201]);
  });

  it('gives up with portInUse when the whole range is busy', async () => {
    const h = harness();
    for (let port = 8200; port < 9000; port += 1) h.busy.add(port);
    await h.supervisor.start(h.siteId, ['web']);
    expect(h.spawned).toEqual([]);
    expect(state(h)).toMatchObject({ state: 'crashed', problem: 'portInUse', port: null });
    expect(h.notes).toEqual(['web: No free port from 8200 to 8999']);
  });

  it('flags notReady when the port stays closed, and is running once it answers after all', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web']);
    await advance(30_000);
    expect(state(h)).toMatchObject({ state: 'starting', problem: 'notReady' });
    h.ready.value = true;
    await advance(2000);
    expect(state(h)).toMatchObject({ state: 'running', problem: null });
  });

  it('is running at once with spawned readiness', async () => {
    const h = harness();
    h.plan = { preferredPort: null, readiness: 'spawned', argv: ['/usr/bin/php', 'artisan', 'queue:listen'] };
    await h.supervisor.start(h.siteId, ['queue']);
    expect(state(h, 'queue')).toMatchObject({ state: 'running', port: null });
    expect(h.notes[0]).toMatch(/· PHP 8\.4\.3 —$/);
  });

  it('restarts a crashed process after 1 s, then 2 s', async () => {
    const h = harness();
    h.ready.value = true;
    await h.supervisor.start(h.siteId, ['web']);
    h.spawned[0]?.exit(255);
    await advance(0);
    expect(state(h)).toMatchObject({
      state: 'restarting',
      restarts: 1,
      exitCode: 255,
      pid: null,
      port: null,
    });
    expect(rows(h)).toEqual([]);
    await advance(999);
    expect(h.spawned).toHaveLength(1);
    await advance(1);
    expect(h.spawned).toHaveLength(2);
    h.spawned[1]?.exit(1);
    await advance(1999);
    expect(h.spawned).toHaveLength(2);
    await advance(1);
    expect(h.spawned).toHaveLength(3);
    expect(state(h)?.restarts).toBe(2);
  });

  it('stops restarting after five exits within 2 minutes: crashLoop', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web']);
    for (let i = 0; i < 5; i += 1) {
      h.spawned.at(-1)?.exit(255);
      await advance(20_000);
    }
    expect(h.spawned).toHaveLength(5);
    expect(state(h)).toMatchObject({ state: 'crashed', problem: 'crashLoop', restarts: 4 });
    expect(h.loops).toEqual(['web']);
  });

  it('stays crashed without sites.autoRestart', async () => {
    const h = harness({ 'sites.autoRestart': false });
    await h.supervisor.start(h.siteId, ['web']);
    h.spawned[0]?.exit(1);
    await advance(60_000);
    expect(state(h)).toMatchObject({ state: 'crashed', problem: null, exitCode: 1 });
    expect(h.spawned).toHaveLength(1);
  });

  it('runs a fix task once: stopped with its exit code, never restarted (§10.4)', async () => {
    const h = harness();
    h.plan = { preferredPort: null, readiness: 'spawned', argv: ['/usr/bin/composer', 'install'], env: {} };
    await h.supervisor.start(h.siteId, ['task-vendor']);
    expect(state(h, 'task-vendor')).toMatchObject({ state: 'running', port: null });
    expect(h.supervisor.keys(h.siteId)).toEqual(['task-vendor']);
    h.spawned[0]?.exit(2);
    await advance(60_000);
    expect(state(h, 'task-vendor')).toMatchObject({ state: 'stopped', exitCode: 2, restarts: 0, pid: null });
    expect(h.spawned).toHaveLength(1);
    expect(rows(h)).toEqual([]);
    expect(h.loops).toEqual([]);
  });

  it('stops the process group with a 3 s grace and answers once it exited', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web']);
    await h.supervisor.stop(h.siteId);
    expect(h.stops).toEqual([{ pid: h.spawned[0]?.pid, graceMs: 3000 }]);
    expect(state(h)).toMatchObject({ state: 'stopped', pid: null, port: null });
    expect(rows(h)).toEqual([]);
  });

  it('stops waiting for an exit 2 s after the SIGKILL', async () => {
    const h = harness();
    h.exitOnStop.value = false;
    await h.supervisor.start(h.siteId, ['web']);
    const stopped = h.supervisor.stop(h.siteId, ['web']);
    await advance(0);
    expect(state(h)?.state).toBe('stopping');
    await advance(5000);
    await stopped;
    expect(state(h)?.state).toBe('stopped');
  });

  it('cancels a pending restart on Stop', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web']);
    h.spawned[0]?.exit(1);
    await advance(0);
    await h.supervisor.stop(h.siteId);
    await advance(10_000);
    expect(h.spawned).toHaveLength(1);
    expect(state(h)?.state).toBe('stopped');
  });

  it('leaves a start that fails before its spawn stopped, with the reason as its problem', async () => {
    const h = harness();
    h.plan.error = suiteError('TOOL_NOT_FOUND', 'No npm', { data: { reason: 'pmNotFound' } });
    await expect(h.supervisor.start(h.siteId, ['vite'])).rejects.toMatchObject({ code: 'TOOL_NOT_FOUND' });
    expect(state(h, 'vite')).toMatchObject({ state: 'stopped', problem: 'pmNotFound' });
  });

  it('tells about state changes at most 4 times a second, the last one always', async () => {
    const h = harness();
    h.ready.value = true;
    await h.supervisor.start(h.siteId, ['web']);
    const before = h.changed;
    await advance(250);
    expect(state(h)?.state).toBe('running');
    expect(h.changed - before).toBeLessThanOrEqual(2);
    expect(h.changed).toBeGreaterThanOrEqual(2);
  });

  it("deletes Vite's public/hot after it stops, only when that process wrote it", async () => {
    const h = harness();
    mkdirSync(path.join(h.root, 'public'));
    const hot = path.join(h.root, 'public', 'hot');
    h.plan = { argv: ['/usr/bin/npm', 'run', 'dev'] };
    await h.supervisor.start(h.siteId, ['vite']);
    writeFileSync(hot, 'http://127.0.0.1:8200');
    utimesSync(hot, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    await h.supervisor.stop(h.siteId);
    expect(existsSync(hot)).toBe(false);

    await h.supervisor.start(h.siteId, ['vite']);
    writeFileSync(hot, 'stale');
    utimesSync(hot, new Date(Date.now() - 60_000), new Date(Date.now() - 60_000));
    await h.supervisor.stop(h.siteId);
    expect(existsSync(hot)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('never deletes a public/hot reached through a link', async () => {
    const h = harness();
    const elsewhere = mkdtempSync(path.join(tmpdir(), 'suite-sites-elsewhere-'));
    roots.push(elsewhere);
    symlinkSync(elsewhere, path.join(h.root, 'public'));
    const hot = path.join(elsewhere, 'hot');
    h.plan = { argv: ['/usr/bin/npm', 'run', 'dev'] };
    await h.supervisor.start(h.siteId, ['vite']);
    writeFileSync(hot, 'http://127.0.0.1:8200');
    utimesSync(hot, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    await h.supervisor.stop(h.siteId);
    expect(existsSync(hot)).toBe(true);
  });

  it('on quit with sites.stopOnQuit, marks every process and signals it', async () => {
    const h = harness();
    await h.supervisor.start(h.siteId, ['web', 'queue']);
    h.exitOnStop.value = false;
    h.supervisor.close();
    expect(h.stops.map((s) => s.pid).sort()).toEqual(h.spawned.map((c) => c.pid).sort());
    expect(rows(h).every((row) => row.stopRequested)).toBe(true);
  });

  it('on quit without sites.stopOnQuit, leaves every process running for the next core', async () => {
    const h = harness({ 'sites.stopOnQuit': false });
    await h.supervisor.start(h.siteId, ['web']);
    h.supervisor.close();
    expect(h.stops).toEqual([]);
    expect(rows(h)).toEqual([expect.objectContaining({ stopRequested: false })]);
  });
});

describe('supervisor re-adoption', () => {
  const row = (h: Harness, extra: Partial<SiteProcessRow> = {}): SiteProcessRow => ({
    siteId: h.siteId,
    processKey: 'web',
    pid: 777,
    startedAt: h.identity.startedAt.toISOString(),
    program: '/usr/bin/php',
    port: 8200,
    logPath: '/data/web.log',
    stopRequested: false,
    ...extra,
  });

  it('re-adopts a process that is still the same program, and restarts it when it dies', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h));
    h.alive.add(777);
    await h.supervisor.adopt();
    expect(state(h)).toMatchObject({ state: 'running', pid: 777, port: 8200 });
    expect(h.notes).toEqual(['web: — still running from the last session —']);
    h.alive.delete(777);
    await advance(2000);
    expect(state(h)).toMatchObject({ state: 'restarting', exitCode: null, restarts: 1 });
    await advance(1000);
    expect(h.spawned).toHaveLength(1);
  });

  it('drops a row whose pid is now another program, and kills nothing', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h, { program: '/usr/bin/vim' }));
    await h.supervisor.adopt();
    expect(rows(h)).toEqual([]);
    expect(h.stops).toEqual([]);
    expect(state(h)).toBeNull();
  });

  it('kills nothing when a re-adopted pid is another program by the time it is stopped', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h));
    h.alive.add(777);
    await h.supervisor.adopt();
    h.identity.program = '/usr/bin/vim';
    await h.supervisor.stop(h.siteId);
    expect(h.stops).toEqual([]);
    expect(rows(h)).toEqual([]);
    expect(state(h)).toMatchObject({ state: 'stopped', pid: null });
  });

  it('takes a re-adopted pid that became another program for an exit, and restarts', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h));
    h.alive.add(777);
    await h.supervisor.adopt();
    h.identity.program = '/usr/bin/vim';
    await advance(30_000);
    expect(rows(h)).toEqual([]);
    expect(state(h)).toMatchObject({ state: 'restarting', restarts: 1 });
    expect(h.stops).toEqual([]);
  });

  // Sites design §5.3: quitting with sites.stopOnQuit signals every site, a re-adopted one included (the daily e2e
  // run found a site from the last session still serving after a quit with it on).
  it('on quit, stops a re-adopted process that is still that process, with what this core spawned', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h));
    h.alive.add(777);
    await h.supervisor.adopt();
    await h.supervisor.start(h.siteId, ['queue']);
    h.exitOnStop.value = false;
    h.supervisor.close();
    expect(h.stops.map((stop) => stop.pid).sort()).toEqual([777, h.spawned[0]?.pid].sort());
    expect(rows(h).every((r) => r.stopRequested)).toBe(true);
    expect(
      rows(h)
        .map((r) => r.processKey)
        .sort(),
    ).toEqual(['queue', 'web']);
  });

  it('on quit, kills nothing whose pid is now another program, and leaves it for the next core', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h));
    h.alive.add(777);
    await h.supervisor.adopt();
    h.identity.program = '/usr/bin/vim';
    h.supervisor.close();
    expect(h.stops).toEqual([]);
    expect(rows(h)).toEqual([expect.objectContaining({ processKey: 'web', stopRequested: true })]);
  });

  it('stops what a quit asked to stop, once it is gone', async () => {
    const h = harness();
    h.store.siteProcesses.put(row(h, { stopRequested: true }));
    h.alive.add(777);
    await h.supervisor.adopt();
    expect(h.stops).toEqual([{ pid: 777, graceMs: 3000 }]);
    expect(rows(h)).toEqual([]);
    expect(state(h)?.state).toBe('stopped');
  });
});
