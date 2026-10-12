import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import { _electron as electron, expect, type ElectronApplication, type Page } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import {
  appEnv,
  closeApp,
  mainEntry,
  mainHookFor,
  packagedExecutable,
  reloadApp,
  waitForWelcome,
  type MainHook,
} from '../../e2e/fixtures/app';
import { reconnectingCoreClient } from '../../e2e/fixtures/core-client';
import { freshDataDir, removeDataDir } from '../../e2e/fixtures/data-dir';
import { Editor, Explorer, Grid, Shell, Welcome } from '../../e2e/pages';
import { postgresConnection } from '../../e2e/seed/connections';
import { plainCell, runSql } from '../../e2e/seed/fixtures';
import type { QueryFn } from '../datasets/types';
import { footprintFromTrace, parsePhysFootprint } from '../footprint';
import type { Requirement, Sample } from '../types';

// What every benchmark shares (WP 3.3): launching the app with the 2.9 harness's pieces, a core client for
// seeding, and the measuring points of 04 §6 (`performance` marks, the main process's appMetrics and queryTimings).

export interface Benchmark {
  id: string;
  /** How long one run may take, set-up included. */
  runTimeoutMs: number;
  run(): Promise<RunResult>;
}

export type RunResult = { sample: Sample; detail?: Record<string, unknown> } | { skip: string };

/** Wall-clock milliseconds with sub-millisecond resolution, comparable with a renderer's timeOrigin + mark. */
export const wallNow = (): number => performance.timeOrigin + performance.now();

/**
 * A window Playwright starts may sit behind others or lack focus; Chromium would then throttle its frames and
 * timers, which no user looking at the window sees. Benchmarks measure the window as if it were in front.
 */
const CHROMIUM_FLAGS = [
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-background-timer-throttling',
];

export interface RunningApp {
  app: ElectronApplication;
  /** The first window, with the welcome view interactive. */
  page: Page;
  mainHook: MainHook;
  dataDir: string;
  /** Wall-clock time just before the app's process was spawned. */
  spawnedAt: number;
  /** A core client over a window port, for seeding; it follows reloads. */
  core: CoreClient;
  close(): Promise<void>;
}

/**
 * Starts the app (built, or packaged with E2E_PACKAGED=1), ready at the welcome view: with a fresh data dir that
 * close() removes, or with `dataDir`, which close() leaves alone.
 */
export async function launch(options: { dataDir?: string } = {}): Promise<RunningApp> {
  const owned = options.dataDir === undefined;
  const dataDir = options.dataDir ?? freshDataDir();
  const env = appEnv(dataDir);
  let app: ElectronApplication | null = null;
  try {
    const packaged = process.env['E2E_PACKAGED'] === '1';
    if (!packaged && !existsSync(mainEntry))
      throw new Error(`No built app at ${mainEntry}; run "pnpm build".`);
    const executablePath = packaged ? packagedExecutable() : undefined;
    const spawnedAt = wallNow();
    app = executablePath
      ? await electron.launch({ executablePath, args: CHROMIUM_FLAGS, env })
      : await electron.launch({ args: [...CHROMIUM_FLAGS, mainEntry], env });
    const page = await app.firstWindow();
    await waitForWelcome(page);
    const core = reconnectingCoreClient(page);
    const running = app;
    return {
      app,
      page,
      mainHook: mainHookFor(app),
      dataDir,
      spawnedAt,
      core,
      async close() {
        core.close();
        await closeApp(running);
        if (owned) removeDataDir(dataDir);
      },
    };
  } catch (error) {
    if (app) await closeApp(app);
    if (owned) removeDataDir(dataDir);
    throw error;
  }
}

/**
 * Quits the app and starts it again on the same data dir, as a user would: nothing of the first session (its
 * page, its seeding sessions in the core) is left. The returned app owns the data dir from then on.
 */
export async function relaunch(running: RunningApp): Promise<RunningApp> {
  running.core.close();
  await closeApp(running.app);
  try {
    const next = await launch({ dataDir: running.dataDir });
    return {
      ...next,
      async close() {
        await next.close();
        removeDataDir(running.dataDir);
      },
    };
  } catch (error) {
    removeDataDir(running.dataDir);
    throw error;
  }
}

/** Opens a saved connection from the welcome view and waits until the explorer shows it. */
export async function connectFromWelcome(page: Page, name: string): Promise<void> {
  await new Welcome(page).connect(name);
  await new Explorer(page).expectConnected(name);
}

export interface Footprint {
  /** MB, summed over `pids`. */
  totalMb: number;
  byPid: Record<number, number>;
  /** Where the numbers came from: Chromium's memory-infra trace, or macOS `footprint` as the fallback. */
  source: 'memory-infra' | 'phys_footprint';
}

/**
 * The private footprint of each process in `pids` (PERF-2, 04 §6): one detailed memory-infra dump through the main
 * process's contentTracing, written next to the app's data; macOS `footprint` when the trace misses a process.
 */
export async function privateFootprint(
  app: ElectronApplication,
  pids: number[],
  dataDir: string,
): Promise<Footprint> {
  const file = path.join(dataDir, 'perf-memory-trace.json');
  let byPid: Record<number, number> = {};
  try {
    await app.evaluate(async ({ contentTracing }, target) => {
      // Light dumps into a small buffer: the trace then costs the processes it measures about nothing (detailed
      // dumps into the default buffer added ~4.5 MB; perf/MEMORY.md). Light dumps still carry the process totals.
      await contentTracing.startRecording({
        included_categories: ['disabled-by-default-memory-infra'],
        excluded_categories: ['*'],
        trace_buffer_size_in_kb: 1024,
        memory_dump_config: { triggers: [{ mode: 'light', periodic_interval_ms: 1000 }] },
      });
      // Long enough for one periodic dump of every process.
      await new Promise((resolve) => setTimeout(resolve, 2500));
      await contentTracing.stopRecording(target);
    }, file);
    byPid = footprintFromTrace(JSON.parse(readFileSync(file, 'utf8')) as unknown[], pids);
  } catch (error) {
    if (process.platform !== 'darwin') throw error;
  }
  if (pids.every((pid) => byPid[pid] !== undefined))
    return { totalMb: sum(Object.values(byPid)), byPid, source: 'memory-infra' };
  if (process.platform !== 'darwin')
    throw new Error(
      `The memory-infra trace has no private footprint for pids ${pids.filter((pid) => byPid[pid] === undefined).join(', ')}`,
    );
  const text = execFileSync(
    'footprint',
    pids.flatMap((pid) => ['-p', String(pid)]),
    {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    },
  );
  const fallback = parsePhysFootprint(text);
  return { totalMb: sum(pids.map((pid) => fallback[pid] ?? 0)), byPid: fallback, source: 'phys_footprint' };
}

const sum = (values: number[]): number => values.reduce((total, value) => total + value, 0);

/** Runs `use` on a freshly launched app and always closes it. */
export async function withApp<T>(use: (running: RunningApp) => Promise<T>): Promise<T> {
  const running = await launch();
  try {
    return await use(running);
  } finally {
    await running.close();
  }
}

/** The wall-clock time of the latest `performance` mark called `name` in the page. */
export async function markWall(page: Page, name: string): Promise<number> {
  await page.waitForFunction((mark) => performance.getEntriesByName(mark).length > 0, name);
  return page.evaluate((mark) => {
    const entries = performance.getEntriesByName(mark);
    return performance.timeOrigin + (entries.at(-1)?.startTime ?? Number.NaN);
  }, name);
}

/** A QueryFn over the core client: rows of the statement as plain values, none for statements without rows. */
export function coreQuery(core: CoreClient, connectionId: string, timeoutMs = 600_000): QueryFn {
  return async (sql) => {
    const outcomes = await runSql(core, connectionId, sql, { timeoutMs, sessionKey: 'tab:perf-seed' });
    return outcomes.at(-1)?.rows?.map((row) => row.map(plainCell)) ?? [];
  };
}

/** Reloads the window so the UI reads what was seeded, then opens a saved connection from the welcome view. */
export async function connectInUi(page: Page, name: string): Promise<void> {
  await reloadApp(page);
  await connectFromWelcome(page, name);
}

/** A Postgres connection to the server's `postgres` database, opened in the UI. */
export async function postgresInUi(running: RunningApp): Promise<{ connectionId: string; name: string }> {
  const connection = await postgresConnection(running.core, 'postgres', 'perf postgres');
  await connectInUi(running.page, connection.name);
  return { connectionId: connection.id, name: connection.name };
}

/** Opens a new query tab and puts `sql` in its editor, without running it. */
export async function newQuery(page: Page, sql: string): Promise<{ editor: Editor; results: () => Grid }> {
  await new Shell(page).runCommand('New query', 'query.newTab');
  const editor = new Editor(page, page.getByTestId('sql-editor').last());
  await editor.content.fill(sql);
  return { editor, results: () => new Grid(page, page.getByTestId('grid.root').last()) };
}

/** The rows a grid knows about so far (its aria-rowcount, less the header row). */
export async function gridRowCount(grid: Grid): Promise<number> {
  const count = await grid.viewport.getAttribute('aria-rowcount');
  return count === null ? 0 : Number(count) - 1;
}

/** Waits until the grid holds `rows` rows: the result finished streaming. */
export async function waitForAllRows(grid: Grid, rows: number, timeoutMs = 600_000): Promise<void> {
  await expect.poll(() => gridRowCount(grid), { timeout: timeoutMs, intervals: [250, 500, 1000] }).toBe(rows);
}

/** Installers `pnpm package` left in apps/desktop/dist (PERF-9), largest first. */
export function installers(): { file: string; mb: number }[] {
  const dist = path.resolve(__dirname, '../../apps/desktop/dist');
  if (!existsSync(dist)) return [];
  return readdirSync(dist)
    .filter((name) => /\.(dmg|zip|exe|msi|AppImage|deb|rpm|snap|pkg)$/.test(name))
    .map((name) => ({ file: name, mb: statSync(path.join(dist, name)).size / 1024 / 1024 }))
    .sort((a, b) => b.mb - a.mb);
}

const MISSING: Record<Requirement, string> = {
  postgres: 'needs postgres (the Docker test environment, or E2E_POSTGRES_URL)',
  packaged: 'needs "pnpm package" (no installer in apps/desktop/dist)',
};

/** Why a benchmark needing `requirement` can't run on this machine, or null when it can. */
export async function missing(requirement: Requirement): Promise<string | null> {
  const { detectAvailable } = await import('../../e2e/requires');
  const offered =
    requirement === 'packaged' ? installers().length > 0 : (await detectAvailable()).includes('postgres');
  return offered ? null : MISSING[requirement];
}
