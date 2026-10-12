import { execFileSync } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { _electron as electron, test, type ElectronApplication, type Page } from '@playwright/test';

import { appEnv, closeApp, mainEntry, packagedExecutable, waitForWelcome } from '../../../e2e/fixtures/app';
import { reconnectingCoreClient } from '../../../e2e/fixtures/core-client';
import { freshDataDir, removeDataDir } from '../../../e2e/fixtures/data-dir';
import { sqliteConnection } from '../../../e2e/seed/connections';
import { ensureSqliteSmall } from '../../datasets/sqlite-small';
import { Explorer, Welcome } from '../../../e2e/pages';
import { connectInUi, coreQuery } from '../../bench/harness';

// PERF-2 profiling (#62): the same scenario as perf/bench/perf-2-idle-memory.ts (one window, one SQLite connection,
// 10 s idle), then everything we can learn about where each process's memory goes, written to PROBE_OUT:
//
// - app.getAppMetrics() for every process, next to `ps` RSS and macOS `footprint` (dirty, compressed, by category);
// - renderer: V8 heap usage before and after a GC, DOM counters, the scripts it has loaded, a heap snapshot;
// - main: process.memoryUsage(), V8 heap spaces, the modules in require.cache, a heap snapshot;
// - core (utility process): the same, through the Node inspector opened with SIGUSR1.
//
//   pnpm exec playwright test -c perf/memory/probe/playwright.config.ts
//   PROBE_RUNS=5  PROBE_SNAPSHOTS=1  PROBE_ARGS="--flag --other"  PROBE_LABEL=name  E2E_PACKAGED=1  PROBE_NO_SEED=1  PROBE_RESTART=1  PROBE_TRACE=1
//   PROBE_FLOOR=none|empty|modules|modules-worker  (the bare Electron app in perf/memory/floor instead)
//
// Each run appends one line to <PROBE_OUT>/summary.jsonl; perf/memory/summarize.ts turns that into the tables.

const IDLE_MS = 10_000;
const runs = Number(process.env['PROBE_RUNS'] ?? '1');
const snapshots = process.env['PROBE_SNAPSHOTS'] === '1';
const extraArgs = (process.env['PROBE_ARGS'] ?? '').split(/\s+/).filter(Boolean);
const label = process.env['PROBE_LABEL'] ?? 'default';
/** Measure the bare Electron app in perf/memory/floor instead (its utility process: none, empty, modules, modules-worker). */
const floor = process.env['PROBE_FLOOR'];
/** Record a Chromium memory-infra trace (allocator dumps for every process) after the idle period. */
const trace = process.env['PROBE_TRACE'] === '1';
const outDir = path.resolve(
  process.env['PROBE_OUT'] ?? path.join(__dirname, '../../../test-results/perf-memory'),
);

// The flags perf/bench/harness.ts launches with, so the numbers compare with PERF-2's.
const CHROMIUM_FLAGS = [
  '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows',
  '--disable-background-timer-throttling',
];

const mb = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;

async function launch(dataDir: string): Promise<ElectronApplication> {
  const env = appEnv(dataDir);
  const args = [...CHROMIUM_FLAGS, ...extraArgs];
  if (floor) {
    env['FLOOR_UTILITY'] = floor;
    return electron.launch({ args: [...args, path.join(__dirname, '../floor/main.js')], env });
  }
  return process.env['E2E_PACKAGED'] === '1'
    ? electron.launch({ executablePath: packagedExecutable(), args, env })
    : electron.launch({ args: [...args, mainEntry], env });
}

interface ProcessRow {
  type: string;
  pid: number;
  name?: string;
  serviceName?: string;
  workingSetMb: number;
  peakWorkingSetMb: number;
  rssMb?: number;
  footprintMb?: number;
  /** footprint's dirty memory (compressed included) by category: V8, PartitionAlloc, the rest. */
  footprintByCategoryMb?: Record<string, number>;
}

// Chromium's macOS VM tags (partition_alloc PageTag): footprint prints 240–255 as "app-specific tag 1–16".
const TAG_NAMES: Record<string, string> = {
  'app-specific tag 16': 'V8',
  'app-specific tag 15': 'Chromium',
  'app-specific tag 14': 'PartitionAlloc',
  'app-specific tag 13': 'BlinkGC',
};

const toMb = (amount: string, unit: string): number =>
  Number(amount) * ({ B: 1 / 1048576, KB: 1 / 1024, MB: 1, GB: 1024 }[unit] ?? 0);

async function appMetrics(app: ElectronApplication): Promise<ProcessRow[]> {
  const rows = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((metric) => ({
      type: metric.type,
      pid: metric.pid,
      name: metric.name,
      serviceName: metric.serviceName,
      workingSetKb: metric.memory.workingSetSize,
      peakWorkingSetKb: metric.memory.peakWorkingSetSize,
    })),
  );
  return rows.map((row) => ({
    type: row.type,
    pid: row.pid,
    ...(row.name ? { name: row.name } : {}),
    ...(row.serviceName ? { serviceName: row.serviceName } : {}),
    workingSetMb: mb(row.workingSetKb * 1024),
    peakWorkingSetMb: mb(row.peakWorkingSetKb * 1024),
  }));
}

/** RSS from `ps`, and macOS `footprint` (its summary written next to the results) for the same processes. */
function osMemory(rows: ProcessRow[], file: string): void {
  const pids = rows.map((row) => String(row.pid));
  const ps = execFileSync('ps', ['-o', 'pid=,rss=', '-p', pids.join(',')], { encoding: 'utf8' });
  for (const line of ps.trim().split('\n')) {
    const [pid, rss] = line.trim().split(/\s+/).map(Number);
    const row = rows.find((candidate) => candidate.pid === pid);
    if (row && rss !== undefined) row.rssMb = mb(rss * 1024);
  }
  if (process.platform !== 'darwin') return;
  const text = execFileSync('footprint', ['--swapped', ...pids.flatMap((pid) => ['-p', pid])], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  writeFileSync(file, text);
  // Each process: a header with its footprint, then its own table (the first one) of dirty memory by category.
  let current: ProcessRow | undefined;
  for (const section of text.split(/^=+$/m)) {
    const header = section.match(/\[(\d+)\]: \d+-bit\s+Footprint: ([\d.]+) (B|KB|MB|GB)/);
    if (header) {
      const row = rows.find((candidate) => candidate.pid === Number(header[1]));
      if (row) row.footprintMb = Math.round(toMb(header[2]!, header[3]!) * 10) / 10;
      current = row;
      continue;
    }
    const pid = current;
    current = undefined;
    const table = section.split(/^Shared with/m)[0] ?? '';
    if (!pid || !/Category/.test(table)) continue;
    const categories: Record<string, number> = {};
    for (const line of table.split('\n')) {
      const match = line.match(
        /^\s*([\d.]+) (B|KB|MB|GB)\s+([\d.]+) (B|KB|MB|GB)\s+([\d.]+) (B|KB|MB|GB)\s+([\d.]+) (B|KB|MB|GB)\s+\d+\s+(.+)$/,
      );
      if (!match || match[9] === 'TOTAL') continue;
      const name = TAG_NAMES[match[9]!.trim()] ?? 'other';
      categories[name] = (categories[name] ?? 0) + toMb(match[1]!, match[2]!);
    }
    for (const key of Object.keys(categories)) categories[key] = Math.round(categories[key]! * 10) / 10;
    pid.footprintByCategoryMb = categories;
  }
}

/** A memory-infra trace with two detailed dumps of every process: its allocators (v8, partition_alloc, malloc, skia, cc…). */
async function recordMemoryTrace(app: ElectronApplication, file: string): Promise<void> {
  // PROBE_TRACE_MODE (detailed, light, background) and PROBE_TRACE_BUFFER_KB: how much the trace itself costs.
  const options = {
    mode: process.env['PROBE_TRACE_MODE'] ?? 'detailed',
    bufferKb: Number(process.env['PROBE_TRACE_BUFFER_KB'] ?? '0'),
  };
  const written = await app.evaluate(
    async ({ contentTracing }, [target, options]) => {
      await contentTracing.startRecording({
        included_categories: ['disabled-by-default-memory-infra'],
        excluded_categories: ['*'],
        ...(options.bufferKb ? { trace_buffer_size_in_kb: options.bufferKb } : {}),
        memory_dump_config: { triggers: [{ mode: options.mode, periodic_interval_ms: 1500 }] },
      });
      await new Promise((resolve) => setTimeout(resolve, 3500));
      return contentTracing.stopRecording(target);
    },
    [file, options] as const,
  );
  if (written !== file) throw new Error(`The trace went to ${written}, not ${file}`);
}

/** The threads a process runs (macOS and Linux `ps -M` / `-T`). */
function threadCount(pid: number): number | null {
  try {
    const flag = process.platform === 'darwin' ? '-M' : '-T';
    return (
      execFileSync('ps', [flag, '-p', String(pid)], { encoding: 'utf8' })
        .trim()
        .split('\n').length - 1
    );
  } catch {
    return null;
  }
}

/** Streams a heap snapshot from a CDP-like `send`/`on` pair into `file`. */
async function writeSnapshot(
  send: (method: string, params?: object) => Promise<unknown>,
  on: (event: string, listener: (params: { chunk: string }) => void) => () => void,
  file: string,
): Promise<number> {
  const stream = createWriteStream(file);
  const off = on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => stream.write(chunk));
  await send('HeapProfiler.takeHeapSnapshot', { reportProgress: false, captureNumericValue: false });
  off();
  await new Promise<void>((resolve) => stream.end(resolve));
  return statSync(file).size;
}

async function probeRenderer(app: ElectronApplication, page: Page, base: string): Promise<object> {
  const cdp = await app.context().newCDPSession(page);
  const send = (method: string, params?: object): Promise<unknown> =>
    cdp.send(method as never, params as never);
  const usage = (await send('Runtime.getHeapUsage')) as { usedSize: number; totalSize: number };
  await send('HeapProfiler.enable');
  await send('HeapProfiler.collectGarbage');
  const afterGc = (await send('Runtime.getHeapUsage')) as { usedSize: number; totalSize: number };
  const dom = await send('Memory.getDOMCounters').catch(() => null);
  // Debugger.enable reports every script the page has parsed so far.
  const parsed: { url: string; length: number }[] = [];
  const onScript = (event: { url: string; length?: number }): void => {
    if (event.url) parsed.push({ url: event.url, length: event.length ?? 0 });
  };
  cdp.on('Debugger.scriptParsed', onScript as never);
  await send('Debugger.enable');
  await send('Debugger.disable');
  cdp.off('Debugger.scriptParsed', onScript as never);
  const scriptKb = parsed
    .filter((script) => script.url.startsWith('file:'))
    .map((script) => ({
      name: script.url.split('/').at(-1) ?? script.url,
      kb: Math.round(script.length / 1024),
    }))
    .sort((a, b) => b.kb - a.kb);
  // What may promote composited layers at idle (each has tiles here and textures in the GPU process): running
  // animations and elements whose style asks for a layer.
  const layerHints = await page.evaluate(() => {
    const describe = (element: Element): string =>
      `${element.tagName.toLowerCase()}${element.getAttribute('data-testid') ? `[${element.getAttribute('data-testid')}]` : ''}.${[...element.classList].slice(0, 4).join('.')}`;
    const animations = document.getAnimations().map((animation) => {
      const target = (animation.effect as KeyframeEffect | null)?.target;
      return `${(animation as CSSAnimation).animationName ?? animation.constructor.name} ${animation.playState} on ${target ? describe(target) : '?'}`;
    });
    const styled: string[] = [];
    for (const element of document.querySelectorAll('*')) {
      const style = getComputedStyle(element);
      const reasons = [
        style.willChange !== 'auto' ? `will-change:${style.willChange}` : '',
        style.backdropFilter !== 'none' ? `backdrop-filter:${style.backdropFilter}` : '',
        /matrix3d|translateZ|translate3d/.test(style.transform) ? `transform:${style.transform}` : '',
        style.position === 'fixed' ? 'fixed' : '',
      ].filter(Boolean);
      // A scroller with something to scroll gets its own composited layer on a high-DPI screen.
      if (
        /(auto|scroll)/.test(`${style.overflowY} ${style.overflowX}`) &&
        (element.scrollHeight > element.clientHeight || element.scrollWidth > element.clientWidth)
      )
        reasons.push(
          `scroller ${element.clientWidth}x${element.clientHeight} of ${element.scrollWidth}x${element.scrollHeight}`,
        );
      if (reasons.length > 0) styled.push(`${describe(element)} ${reasons.join(' ')}`);
    }
    return { animations, styled };
  });
  let snapshotBytes = 0;
  if (snapshots)
    snapshotBytes = await writeSnapshot(
      send,
      (event, listener) => {
        cdp.on(event as never, listener as never);
        return () => cdp.off(event as never, listener as never);
      },
      `${base}-renderer.heapsnapshot`,
    );
  await cdp.detach();
  return {
    heapUsedMb: mb(usage.usedSize),
    heapTotalMb: mb(usage.totalSize),
    heapUsedAfterGcMb: mb(afterGc.usedSize),
    heapTotalAfterGcMb: mb(afterGc.totalSize),
    dom,
    layerHints,
    loadedAssets: scriptKb,
    loadedAssetsKb: scriptKb.reduce((sum, script) => sum + (script.kb ?? 0), 0),
    snapshotBytes,
  };
}

async function probeMain(app: ElectronApplication, base: string): Promise<object> {
  return app.evaluate(
    (_electron, [file, take]) => {
      const main = (process as unknown as { mainModule: NodeJS.Module }).mainModule;
      const req = (id: string): unknown => main.require(id);
      const v8 = req('node:v8') as typeof import('node:v8');
      const modules = Object.keys((req('node:module') as { _cache: object })._cache);
      v8.setFlagsFromString('--expose-gc');
      const heapBeforeGcMb = Math.round((process.memoryUsage().heapUsed / 1048576) * 10) / 10;
      ((req('node:vm') as typeof import('node:vm')).runInNewContext('gc') as () => void)();
      const mbOf = (bytes: number): number => Math.round((bytes / 1024 / 1024) * 10) / 10;
      const memory = process.memoryUsage();
      const result = {
        rssMb: mbOf(memory.rss),
        heapUsedBeforeGcMb: heapBeforeGcMb,
        heapUsedMb: mbOf(memory.heapUsed),
        heapTotalMb: mbOf(memory.heapTotal),
        externalMb: mbOf(memory.external),
        arrayBuffersMb: mbOf(memory.arrayBuffers),
        heapSpaces: v8.getHeapSpaceStatistics().map((space) => ({
          space: space.space_name,
          usedMb: mbOf(space.space_used_size),
          sizeMb: mbOf(space.space_size),
        })),
        moduleCount: modules.length,
        modules: modules.map((id) => id.replace(/^.*node_modules\//, 'node_modules/')),
        snapshot: take ? v8.writeHeapSnapshot(file) : null,
      };
      return result;
    },
    [`${base}-main.heapsnapshot`, snapshots] as [string, boolean],
  );
}

/** Opens the core's Node inspector with SIGUSR1 and talks CDP to it over a WebSocket. */
async function probeCore(pid: number, base: string): Promise<object> {
  process.kill(pid, 'SIGUSR1');
  let target: { webSocketDebuggerUrl: string } | undefined;
  for (let attempt = 0; attempt < 50 && !target; attempt++) {
    try {
      const list = (await (await fetch('http://127.0.0.1:9229/json/list')).json()) as {
        webSocketDebuggerUrl: string;
      }[];
      target = list[0];
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  if (!target) return { error: 'the core opened no inspector on SIGUSR1' };
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve);
    socket.addEventListener('error', reject);
  });
  let nextId = 1;
  const pending = new Map<number, (value: unknown) => void>();
  const listeners = new Map<string, Set<(params: never) => void>>();
  socket.addEventListener('message', (event) => {
    const message = JSON.parse(String(event.data)) as {
      id?: number;
      method?: string;
      params?: never;
      result?: unknown;
      error?: unknown;
    };
    if (message.id !== undefined)
      pending.get(message.id)?.(message.error ? { error: message.error } : message.result);
    else if (message.method)
      for (const listener of listeners.get(message.method) ?? []) listener(message.params as never);
  });
  const send = (method: string, params: object = {}): Promise<unknown> =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      socket.send(JSON.stringify({ id, method, params }));
    });
  const on = (event: string, listener: (params: { chunk: string }) => void): (() => void) => {
    const set = listeners.get(event) ?? new Set();
    set.add(listener);
    listeners.set(event, set);
    return () => set.delete(listener);
  };
  const evaluate = async (expression: string): Promise<unknown> => {
    const reply = (await send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      includeCommandLineAPI: true,
    })) as {
      result?: { value?: unknown };
      exceptionDetails?: unknown;
    };
    return reply.exceptionDetails ? { exception: reply.exceptionDetails } : reply.result?.value;
  };
  // NodeWorker.enable reports every worker thread the process runs (a SQLite session each).
  const workers: string[] = [];
  const offWorkers = on('NodeWorker.attachedToWorker', (params) =>
    workers.push((params as unknown as { workerInfo: { url: string } }).workerInfo.url),
  );
  await send('NodeWorker.enable', { waitForDebuggerOnStart: false });
  await new Promise((resolve) => setTimeout(resolve, 500));
  offWorkers();
  await send('NodeWorker.disable');
  const before = await evaluate(`(() => { const m = process.memoryUsage(); return m; })()`);
  await send('HeapProfiler.enable');
  await send('HeapProfiler.collectGarbage');
  const info = await evaluate(`(() => {
    const req = require;
    const v8 = req('node:v8');
    const mbOf = (b) => Math.round(b / 1048576 * 10) / 10;
    const m = process.memoryUsage();
    let workers = null;
    try { workers = process.getActiveResourcesInfo().filter((r) => /Worker|MessagePort/.test(r)).length; } catch {}
    return {
      rssMb: mbOf(m.rss), heapUsedMb: mbOf(m.heapUsed), heapTotalMb: mbOf(m.heapTotal),
      externalMb: mbOf(m.external), arrayBuffersMb: mbOf(m.arrayBuffers),
      heapSpaces: v8.getHeapSpaceStatistics().map((s) => ({ space: s.space_name, usedMb: mbOf(s.space_used_size), sizeMb: mbOf(s.space_size) })),
      activeResources: process.getActiveResourcesInfo(),
      execArgv: process.execArgv,
      modules: Object.keys(req('node:module')._cache).map((id) => id.replace(/^.*node_modules\\//, 'node_modules/')),
    };
  })()`);
  let snapshotBytes = 0;
  if (snapshots) snapshotBytes = await writeSnapshot(send, on, `${base}-core.heapsnapshot`);
  socket.close();
  return {
    beforeGc: before,
    workers: workers.length,
    workerUrls: workers,
    ...(info as object),
    snapshotBytes,
  };
}

test('PERF-2 memory probe', async () => {
  test.setTimeout(runs * 240_000 + 60_000);
  mkdirSync(outDir, { recursive: true });
  for (let run = 0; run < runs; run++) {
    const dataDir = freshDataDir();
    let app = await launch(dataDir);
    try {
      let page = await app.firstWindow();
      if (!floor) {
        await waitForWelcome(page);
        const core = reconnectingCoreClient(page);
        const connection = await sqliteConnection(core, dataDir, { name: 'perf sqlite' });
        // PROBE_NO_SEED=1: an empty database, so no seeding session is left in the core.
        if (process.env['PROBE_NO_SEED'] !== '1') await ensureSqliteSmall(coreQuery(core, connection.id));
        core.close();
        if (process.env['PROBE_RESTART'] === '1') {
          // PROBE_RESTART=1: quit and start again instead of reloading, as a user would: no seeding session in the
          // core, no reloaded page's leftovers in the renderer.
          await closeApp(app);
          app = await launch(dataDir);
          page = await app.firstWindow();
          await waitForWelcome(page);
          await new Welcome(page).connect(connection.name);
          await new Explorer(page).expectConnected(connection.name);
        } else {
          await connectInUi(page, connection.name);
        }
      }
      await new Promise((resolve) => setTimeout(resolve, IDLE_MS));

      // The PERF-2 number first, before probing disturbs anything.
      const processes = await appMetrics(app);
      const stamp = `${label}-${new Date().toISOString().replace(/[:.]/g, '-')}-run${run + 1}`;
      const base = path.join(outDir, stamp);
      osMemory(processes, `${base}-footprint.txt`);
      const totalMb = Math.round(processes.reduce((sum, row) => sum + row.workingSetMb, 0));
      const coreRow = processes.find(
        (row) => row.type === 'Utility' && !/network/i.test(`${row.name} ${row.serviceName}`),
      );

      if (trace) await recordMemoryTrace(app, `${base}-memory-trace.json`);
      const renderer = await probeRenderer(app, page, base);
      const main = await probeMain(app, base);
      const coreInfo =
        coreRow && !floor ? await probeCore(coreRow.pid, base) : { error: 'no core process probed' };
      const loadavg = (await import('node:os')).loadavg();
      const result = {
        label,
        run: run + 1,
        args: extraArgs,
        loadavg,
        totalMb,
        processes,
        renderer,
        main,
        core: coreInfo,
      };
      writeFileSync(`${base}.json`, JSON.stringify(result, null, 2));
      const byType = (key: 'workingSetMb' | 'footprintMb'): Record<string, number> => {
        const sums: Record<string, number> = {};
        for (const row of processes) {
          const kind =
            row.type === 'Utility' ? (/network/i.test(`${row.serviceName}`) ? 'Network' : 'Core') : row.type;
          sums[kind] = Math.round((sums[kind] ?? 0) + (row[key] ?? 0));
        }
        return sums;
      };
      appendFileSync(
        path.join(outDir, 'summary.jsonl'),
        `${JSON.stringify({
          label,
          run: run + 1,
          packaged: process.env['E2E_PACKAGED'] === '1',
          floor: floor ?? null,
          loadavg: loadavg.map((value) => Math.round(value * 10) / 10),
          totalMb,
          footprintMb: Math.round(processes.reduce((sum, row) => sum + (row.footprintMb ?? 0), 0)),
          workingSetMb: byType('workingSetMb'),
          footprintByTypeMb: byType('footprintMb'),
          coreWorkers: (coreInfo as { workers?: number }).workers ?? null,
          coreThreads: coreRow ? threadCount(coreRow.pid) : null,
          rendererHeapAfterGcMb: (renderer as { heapUsedAfterGcMb?: number }).heapUsedAfterGcMb,
          mainHeapUsedMb: (main as { heapUsedMb?: number }).heapUsedMb,
          coreHeapUsedMb: (coreInfo as { heapUsedMb?: number }).heapUsedMb ?? null,
        })}\n`,
      );
      console.log(
        `${label} run ${run + 1}: ${totalMb} MB  ` +
          processes
            .map(
              (row) =>
                `${row.type}${row.serviceName ? `(${row.serviceName})` : ''}=${Math.round(row.workingSetMb)}/fp ${Math.round(row.footprintMb ?? 0)}`,
            )
            .join(' '),
      );
    } finally {
      await closeApp(app);
      removeDataDir(dataDir);
    }
  }
});
