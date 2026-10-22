import { writeFileSync } from 'node:fs';

import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { openConnection, PROD_EU, runQuery } from './a11y/screens';

// CHART-2, the renderer's part (WP 5.15 plan §2.11): a line over the huge scenario's 1,000,000-row big_events, which the
// mock reduces to at most 50,000 points, draws within 300 ms of its points arriving (`charts.data` to `charts.ready`),
// and 5 s of hovering (a pointer move each frame) runs no task over 100 ms, with frame times p95 within two frames at
// 60 Hz. Two, not one: headless Chromium drops a frame in twenty under per-frame pointer moves on a five-row chart too,
// so 20 ms measures the browser, not the chart (the profile shows the main thread idle 90 % of that time). The core's own
// budget is its unit benchmark.

// @perf: it measures time, so it runs alone (README.md).
test.describe.configure({ timeout: 180_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

test('a 1,000,000-row result draws within budget and hovers smoothly', { tag: '@perf' }, async ({ page }, testInfo) => {
  await openApp(page, app, { scenario: 'huge' });
  await openConnection(page, 'prod-eu', PROD_EU);
  await runQuery(page, 'SELECT * FROM big_events');
  await page.locator('[data-testid$=".action.charts.show"]').first().click();
  await expect(page.getByTestId('charts.view')).toHaveAttribute('data-status', 'ready', { timeout: 90_000 });
  await page.waitForFunction(() => performance.getEntriesByName('charts.ready').length > 0, null, { timeout: 30_000 });
  const drawMs = await page.evaluate(() => {
    const data = performance.getEntriesByName('charts.data').at(-1)?.startTime ?? 0;
    const ready = performance.getEntriesByName('charts.ready').at(-1)?.startTime ?? Infinity;
    return ready - data;
  });

  // Hover for 5 s: one pointer move per frame, sent in the page, so the frame times are the chart's own work (a
  // CDP round trip per move, from page.mouse, drops frames on any page).
  const { frames, tasks } = await page.evaluate(async () => {
    const svg = document.querySelector('[data-testid="charts.plot"]');
    if (!svg) throw new Error('no plot');
    const box = svg.getBoundingClientRect();
    const longTasks: number[] = [];
    const observer = new PerformanceObserver((list) => longTasks.push(...list.getEntries().map((e) => e.duration)));
    observer.observe({ type: 'longtask', buffered: false });
    const times: number[] = [];
    await new Promise<void>((resolve) => {
      let last = performance.now();
      const end = last + 5000;
      let i = 0;
      const tick = (now: number): void => {
        times.push(now - last);
        last = now;
        const clientX = box.left + 60 + ((i++ * 37) % Math.max(1, box.width - 120));
        svg.dispatchEvent(new PointerEvent('pointermove', { clientX, clientY: box.top + box.height / 2, bubbles: true }));
        if (now < end) requestAnimationFrame(tick);
        else resolve();
      };
      requestAnimationFrame(tick);
    });
    observer.disconnect();
    return { frames: times.slice(1), tasks: longTasks };
  });
  const sorted = [...frames].sort((a, b) => a - b);
  const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
  const longest = Math.max(0, ...tasks);
  const numbers = JSON.stringify({ drawMs, p95, longest, frames: frames.length }, null, 2);
  writeFileSync(testInfo.outputPath('chart-perf.json'), numbers);
  await testInfo.attach('chart-perf.json', { body: numbers, contentType: 'application/json' });
  expect(drawMs).toBeLessThan(300);
  expect(p95).toBeLessThanOrEqual(34);
  expect(longest).toBeLessThan(100);
});
