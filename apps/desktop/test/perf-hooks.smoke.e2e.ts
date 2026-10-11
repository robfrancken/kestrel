import { expect, test } from '@playwright/test';

import { freshDataDir, launch, mainHook, removeDataDir } from './launch';
import { expectCoreReachable } from './renderer-checks';

// The measuring points WP 3.3's benchmarks and WP 2.9's launcher rely on (04 §6).

test('the welcome view sets welcome-interactive, and appMetrics reports every process', async () => {
  test.setTimeout(180_000);
  const dataDir = freshDataDir();
  const app = await launch(dataDir);
  try {
    const page = await app.firstWindow();
    await expectCoreReachable(page);
    await expect
      .poll(() => page.evaluate(() => performance.getEntriesByName('welcome-interactive').length))
      .toBe(1);
    const metrics = await mainHook(app, 'appMetrics');
    expect(metrics.map((m) => m.type)).toEqual(expect.arrayContaining(['Browser', 'Tab']));
    for (const metric of metrics) expect(metric.workingSetKb).toBeGreaterThan(0);
  } finally {
    await app.close();
    removeDataDir(dataDir);
  }
});
