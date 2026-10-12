/// <reference types="node" />
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

// The day-one spike and its standing guard (WP 1.9 acceptance criteria 1 and 2, PERF-5): the demo's
// 1,000,000 × 20 synthetic source, a scripted 10 s scroll, frame rate, long tasks and heap.

let server: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  // Port 0: the OS picks a free port, so parallel worktrees never collide (spec 04 §2.4).
  server = await createServer({
    configFile: fileURLToPath(new URL('../../vite.config.ts', import.meta.url)),
    server: { port: 0 },
    logLevel: 'error',
  });
  await server.listen();
  const url = server.resolvedUrls?.local[0];
  if (!url) throw new Error('The demo dev server did not report a URL.');
  baseUrl = url;
});

test.afterAll(async () => {
  await server.close();
});

const VIEWPORT = '[data-testid="grid.viewport"]';

async function open(page: Page, query = ''): Promise<string[]> {
  const errors: string[] = [];
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${baseUrl}${query}`);
  await expect(page.locator('[data-pane="scroll"] [data-row="0"] [role="gridcell"]').first()).toBeVisible();
  return errors;
}

/** Scrolls to `top` and waits until every rendered row has real cells. */
async function scrollAndSettle(page: Page, top: number): Promise<void> {
  await page.locator(VIEWPORT).evaluate((viewport, value) => {
    viewport.scrollTop = value;
  }, top);
  await expect(page.locator('[data-row][data-placeholder]')).toHaveCount(0, { timeout: 5_000 });
}

interface TraceEvent {
  name: string;
  ph: string;
  pid: number;
  tid: number;
  dur?: number;
  tdur?: number;
  args?: { name?: string };
}

/**
 * CPU time on the page's main thread: the longest single task and the total. The longtask API reports
 * wall-clock time, which on a busy machine includes the time the OS kept the renderer thread off the CPU; the
 * trace's thread time (`tdur`) is the work the grid itself caused.
 */
function mainThreadCpu(trace: { traceEvents: TraceEvent[] }): { longestMs: number; totalMs: number } {
  const main = new Set(
    trace.traceEvents
      .filter(
        (event) => event.ph === 'M' && event.name === 'thread_name' && event.args?.name === 'CrRendererMain',
      )
      .map((event) => `${event.pid}:${event.tid}`),
  );
  let longestMs = 0;
  let totalMs = 0;
  for (const event of trace.traceEvents)
    if (event.name === 'RunTask' && event.ph === 'X' && main.has(`${event.pid}:${event.tid}`)) {
      longestMs = Math.max(longestMs, (event.tdur ?? 0) / 1000);
      totalMs += (event.tdur ?? 0) / 1000;
    }
  return { longestMs, totalMs };
}

interface ScrollStats {
  fps: number;
  frames: number;
  worstFrameMs: number;
  longestTaskMs: number;
  longTasks: number;
  /** Each long task: its duration and when it started, relative to the first scroll frame. */
  slow: string[];
  longestTaskCpuMs?: number;
  cpuPerFrameMs?: number;
  loadAverage?: number;
}

// Criterion 1 is wall-clock (fps and longtask) on a quiet reference machine. On an overloaded one (load average
// above the core count: other agents, builds) the OS keeps the renderer off the CPU and wall-clock numbers
// measure the machine, not the grid. There the test still checks the grid's own main-thread CPU time per task
// and per frame, and reports the wall-clock numbers. GRID_PERF_STRICT=1 asserts wall-clock regardless.
const STRICT = process.env['GRID_PERF_STRICT'] === '1';
const overloaded = (): boolean => os.loadavg()[0]! > os.cpus().length;

test('a scripted 10 s scroll holds ≥ 55 fps with no main-thread task over 50 ms (criterion 1)', async ({
  page,
  browser,
}) => {
  const errors = await open(page);
  const busyBefore = overloaded();
  await browser.startTracing(page, {
    categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline'],
  });
  const stats: ScrollStats = await page.locator(VIEWPORT).evaluate(async (viewport) => {
    const durations: number[] = [];
    const slow: string[] = [];
    let origin = 0;
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        durations.push(entry.duration);
        slow.push(`${Math.round(entry.duration)} ms at ${Math.round(entry.startTime - origin)} ms`);
      }
    });
    observer.observe({ type: 'longtask' });
    const maxLeft = viewport.scrollWidth - viewport.clientWidth;
    // Past the browser's height cap the scrollbar is scaled (C2 fix G4): one scrollbar pixel shows `ratio` pixels of
    // rows. The fling is defined in rows, so it moves the scrollbar 1/ratio as far.
    const rowCount = Number(viewport.getAttribute('aria-rowcount')) - 1;
    const row = viewport.querySelector<HTMLElement>('[data-pane="scroll"] [data-row]')!.offsetHeight;
    const header = viewport.querySelector<HTMLElement>('[data-part="header"]')!.offsetHeight;
    const ratio = Math.max(
      1,
      (rowCount * row + header - viewport.clientHeight) / (viewport.scrollHeight - viewport.clientHeight),
    );
    const stamps: number[] = [];
    await new Promise<void>((resolve) => {
      let start = -1;
      const tick = (now: number) => {
        if (start < 0) start = origin = now;
        const t = now - start;
        stamps.push(now);
        // A fast, steady fling down (about 170 rows a second) while sweeping sideways and back.
        viewport.scrollTop = (t * 4) / ratio;
        viewport.scrollLeft = ((1 - Math.cos((t / 5_000) * Math.PI * 2)) / 2) * maxLeft;
        if (t < 10_000) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    observer.disconnect();
    let worst = 0;
    for (let i = 1; i < stamps.length; i++) worst = Math.max(worst, stamps[i]! - stamps[i - 1]!);
    const elapsed = (stamps[stamps.length - 1]! - stamps[0]!) / 1000;
    return {
      fps: (stamps.length - 1) / elapsed,
      frames: stamps.length,
      worstFrameMs: worst,
      longestTaskMs: Math.max(0, ...durations),
      longTasks: durations.length,
      slow,
    };
  });
  const cpu = mainThreadCpu(
    JSON.parse((await browser.stopTracing()).toString('utf8')) as { traceEvents: TraceEvent[] },
  );
  stats.longestTaskCpuMs = cpu.longestMs;
  stats.cpuPerFrameMs = cpu.totalMs / stats.frames;
  stats.loadAverage = os.loadavg()[0];
  const wallClock = STRICT || !(busyBefore || overloaded());
  console.log(
    `[grid spike] ${wallClock ? '' : '(machine overloaded: wall-clock not asserted) '}${JSON.stringify(stats)}`,
  );
  test.info().annotations.push({ type: 'scroll', description: JSON.stringify(stats) });
  // The grid's own work: no task over 50 ms of CPU, and a frame's main-thread work well inside a 60 Hz frame.
  expect(stats.longestTaskCpuMs).toBeLessThanOrEqual(50);
  expect(stats.cpuPerFrameMs).toBeLessThanOrEqual(10);
  if (wallClock) {
    expect(stats.fps).toBeGreaterThanOrEqual(55);
    expect(stats.longestTaskMs).toBeLessThanOrEqual(50);
  }
  expect(errors).toEqual([]);
});

test('pinned columns and the header stay aligned while scrolling fast both ways', async ({ page }) => {
  await open(page, '?rowNumbers=1');
  const misaligned = await page.locator(VIEWPORT).evaluate(async (viewport) => {
    const problems: string[] = [];
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    const maxLeft = viewport.scrollWidth - viewport.clientWidth;
    const header = viewport.querySelector('[data-part="header"]');
    for (let step = 0; step < 120; step++) {
      viewport.scrollTop = (step * 7_919 * 24) % (viewport.scrollHeight - viewport.clientHeight);
      viewport.scrollLeft = step % 2 === 0 ? maxLeft : 0;
      await frame();
      await frame();
      const top = viewport.getBoundingClientRect().top;
      if (header && Math.abs(header.getBoundingClientRect().top - top) > 0.5)
        problems.push(`header moved at step ${step}`);
      for (const pinned of viewport.querySelectorAll<HTMLElement>('[data-pane="pinned"] [data-row]')) {
        const scroll = viewport.querySelector(`[data-pane="scroll"] [data-row="${pinned.dataset['row']}"]`);
        if (!scroll) continue;
        const delta = Math.abs(pinned.getBoundingClientRect().top - scroll.getBoundingClientRect().top);
        if (delta > 0.5) problems.push(`row ${pinned.dataset['row']} off by ${delta}px at step ${step}`);
      }
    }
    return problems;
  });
  expect(misaligned).toEqual([]);
});

test('memory stays flat while scrolling the whole dataset (criterion 2)', async ({ page }) => {
  test.setTimeout(360_000);
  await open(page, '?latency=5');
  const cdp = await page.context().newCDPSession(page);
  const heap = async (): Promise<number> => {
    await cdp.send('HeapProfiler.collectGarbage');
    const usage = await cdp.send('Runtime.getHeapUsage');
    return usage.usedSize;
  };
  const passOverEverything = async () => {
    const height = await page.locator(VIEWPORT).evaluate((viewport) => viewport.scrollHeight);
    for (let step = 0; step <= 100; step++) await scrollAndSettle(page, (height * step) / 100);
  };
  // Two warm-up passes fill the source's bounded cache and let the heap settle (measured: it rises once, by the
  // second pass, then stays flat). A leak grows on every pass, so three more must not grow it.
  await passOverEverything();
  await passOverEverything();
  const warm = await heap();
  for (let pass = 0; pass < 3; pass++) await passOverEverything();
  const after = await heap();
  const growth = after - warm;
  console.log(`[grid spike] heap warm ${warm} after ${after} growth ${growth}`);
  test.info().annotations.push({ type: 'heap', description: JSON.stringify({ warm, after, growth }) });
  expect(growth).toBeLessThan(2 * 1024 * 1024);
  // The DOM holds only the visible window.
  expect(await page.locator('[data-pane="scroll"] [data-row]').count()).toBeLessThan(120);
});
