import { expect } from '@playwright/test';

import { openApp, test, type MockApp } from './_harness';
import { openConnection, PROD_EU } from './a11y/screens';

// ERD-1 (WP 5.8 plan §2.11): the 300-table schema of the erDiagram scenario lays out in under 3 s from Show diagram to
// the first laid-out frame, then 5 s of scripted pan and zoom keep frame times p95 ≤ 20 ms with no task over 100 ms.

// @perf: it measures time, so it runs alone (README.md).
test.describe.configure({ timeout: 120_000 });

let app: MockApp;
test.beforeAll(({ mockApp }) => {
  app = mockApp;
});

test(
  'a 300-table diagram lays out within budget and pans and zooms smoothly',
  { tag: '@perf' },
  async ({ page }, testInfo) => {
    const errors: string[] = [];
    await openApp(page, app, { scenario: 'erDiagram', errors });
    await openConnection(page, 'prod-eu', PROD_EU);
    await page.getByTestId('explorer.node.schema.app').click({ button: 'right' });
    const started = await page.evaluate(() => performance.now());
    await page.getByTestId('explorer.menu.item.erDiagram.open').click();
    await page.waitForFunction(() => performance.getEntriesByName('erDiagram.ready').length > 0, null, {
      timeout: 30_000,
    });
    const readyMs = await page.evaluate(
      (t0) => (performance.getEntriesByName('erDiagram.ready')[0]?.startTime ?? Infinity) - t0,
      started,
    );
    await expect(page.getByTestId('erDiagram.canvas')).toHaveAttribute('data-layout-runner', 'worker');

    // Pan and zoom for 5 s with the wheel over the canvas, recording frame times and long tasks.
    const box = await page.getByTestId('erDiagram.canvas').boundingBox();
    if (!box) throw new Error('no canvas');
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.evaluate(() => {
      const w = window as unknown as { frames: number[]; tasks: number[]; recording: boolean };
      w.frames = [];
      w.tasks = [];
      w.recording = true;
      new PerformanceObserver((list) => w.tasks.push(...list.getEntries().map((e) => e.duration))).observe({
        type: 'longtask',
        buffered: false,
      });
      let last = performance.now();
      const tick = (now: number) => {
        w.frames.push(now - last);
        last = now;
        if (w.recording) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    const end = Date.now() + 5000;
    for (let i = 0; Date.now() < end; i++) {
      if (i % 20 < 10) await page.mouse.wheel(i % 40 < 20 ? 40 : -40, 25);
      else {
        await page.keyboard.down('Control');
        await page.mouse.wheel(0, i % 40 < 30 ? -30 : 30);
        await page.keyboard.up('Control');
      }
    }
    const { frames, tasks } = await page.evaluate(() => {
      const w = window as unknown as { frames: number[]; tasks: number[]; recording: boolean };
      w.recording = false;
      return { frames: w.frames.slice(1), tasks: w.tasks };
    });
    const sorted = [...frames].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)] ?? 0;
    testInfo.annotations.push({
      type: 'performance',
      description: `ready ${readyMs.toFixed(0)} ms, frame p95 ${p95.toFixed(1)} ms over ${frames.length} frames, longest task ${Math.max(0, ...tasks).toFixed(0)} ms`,
    });
    console.log(testInfo.annotations.at(-1)?.description);
    expect(readyMs).toBeLessThan(3000);
    expect(p95).toBeLessThanOrEqual(20);
    expect(tasks.filter((d) => d > 100)).toEqual([]);
    expect(errors).toEqual([]);
  },
);
