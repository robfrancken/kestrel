import { waitForAllRows, withApp, type Benchmark } from './harness';
import { runWideQuery, WIDE_ROWS } from './wide-result';

// PERF-5 (04 §6): the complete 1,000,000 × 20 result, scrolled for 10 s with `mouse.wheel` steps. Frames are
// counted with requestAnimationFrame and main-thread tasks over 50 ms with a `longtask` PerformanceObserver.
// Budget: average ≥ 55 fps, and no task > 50 ms.

const SCROLL_MS = 10_000;
const WHEEL_STEP_PX = 240;

interface ScrollProbe {
  frames: number;
  startedAt: number;
  longest: number;
  longTasks: number;
  stop: boolean;
}

export const perf5: Benchmark = {
  id: 'PERF-5',
  runTimeoutMs: 600_000,
  run: () =>
    withApp(async (running) => {
      const page = running.page;
      const { results } = await runWideQuery(running);
      const grid = results();
      await waitForAllRows(grid, WIDE_ROWS);
      await grid.viewport.hover();
      await page.evaluate(() => {
        const probe: ScrollProbe = {
          frames: 0,
          startedAt: performance.now(),
          longest: 0,
          longTasks: 0,
          stop: false,
        };
        (window as unknown as { perfProbe: ScrollProbe }).perfProbe = probe;
        const frame = (): void => {
          if (probe.stop) return;
          probe.frames += 1;
          requestAnimationFrame(frame);
        };
        requestAnimationFrame(frame);
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            probe.longTasks += 1;
            probe.longest = Math.max(probe.longest, entry.duration);
          }
        }).observe({ type: 'longtask' });
      });
      // Wheel steps for 10 s, each followed by the next frame, so the pace follows the renderer.
      const until = Date.now() + SCROLL_MS;
      while (Date.now() < until) {
        await page.mouse.wheel(0, WHEEL_STEP_PX);
        await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      }
      const probe = await page.evaluate(() => {
        const p = (window as unknown as { perfProbe: ScrollProbe }).perfProbe;
        p.stop = true;
        return { ...p, elapsed: performance.now() - p.startedAt };
      });
      // Proof the measurement saw what it claims: the grid moved, and this Chromium reports long tasks at all.
      const scrolledPx = await grid.viewport.evaluate((element) => element.scrollTop);
      const longTaskSupported = await page.evaluate(() =>
        PerformanceObserver.supportedEntryTypes.includes('longtask'),
      );
      if (scrolledPx === 0) throw new Error('The wheel steps did not scroll the grid.');
      if (!longTaskSupported) throw new Error('This renderer does not report long tasks.');
      return {
        sample: { fps: probe.frames / (probe.elapsed / 1000), 'longest-task': probe.longest },
        detail: { frames: probe.frames, elapsedMs: probe.elapsed, longTasks: probe.longTasks, scrolledPx },
      };
    }),
};
