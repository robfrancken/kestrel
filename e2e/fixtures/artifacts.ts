import { existsSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';

import type { ElectronApplication, TestInfo } from '@playwright/test';

// What a failing test leaves behind (WP 2.9 item 5): the app's Playwright trace, a screenshot of every window, a
// video of every window, and the main and core logs from its data directory. Passing tests keep none of it.

export function failed(testInfo: TestInfo): boolean {
  return testInfo.status === 'failed' || testInfo.status === 'timedOut' || testInfo.status === 'interrupted';
}

export function videoDir(testInfo: TestInfo): string {
  return testInfo.outputPath('videos');
}

export async function startTrace(app: ElectronApplication): Promise<void> {
  await app.context().tracing.start({ screenshots: true, snapshots: true });
}

/** Before the app closes: the trace and the screenshots (only on failure; the trace stops either way). */
export async function collectFromRunningApp(app: ElectronApplication, testInfo: TestInfo): Promise<void> {
  if (!failed(testInfo)) {
    await app
      .context()
      .tracing.stop()
      .catch(() => undefined);
    return;
  }
  for (const [index, window] of app.windows().entries()) {
    const file = testInfo.outputPath(`window-${index + 1}.png`);
    const saved = await window.screenshot({ path: file, timeout: 10_000 }).catch(() => null);
    if (saved)
      await testInfo.attach(`screenshot: window ${index + 1}`, { path: file, contentType: 'image/png' });
  }
  const trace = testInfo.outputPath('app-trace.zip');
  const stopped = await app
    .context()
    .tracing.stop({ path: trace })
    .then(() => true)
    .catch(() => false);
  if (stopped) await testInfo.attach('app trace', { path: trace, contentType: 'application/zip' });
}

/** After the app closed: its videos (finished only now) and its logs, before the data directory goes. */
export async function collectAfterClose(dataDir: string, testInfo: TestInfo): Promise<void> {
  const videos = videoDir(testInfo);
  if (!failed(testInfo)) {
    // When closeApp had to kill the app, Playwright is still finishing its videos: it can create a video's file
    // while the folder is being removed (ENOTEMPTY), and Windows can't remove a file still open (EBUSY, EPERM). Node
    // retries those for about five seconds, then throws.
    rmSync(videos, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    return;
  }
  if (existsSync(videos)) {
    for (const file of readdirSync(videos).filter((name) => name.endsWith('.webm')))
      await testInfo.attach(`video: ${file}`, { path: path.join(videos, file), contentType: 'video/webm' });
  }
  await attachLogs(dataDir, testInfo);
}

/** The app's main and core logs, from its data directory. */
export async function attachLogs(dataDir: string, testInfo: TestInfo): Promise<void> {
  const logs = path.join(dataDir, 'logs');
  if (!existsSync(logs)) return;
  for (const file of readdirSync(logs).filter((name) => name.endsWith('.log')))
    await testInfo.attach(`log: ${file}`, { path: path.join(logs, file), contentType: 'text/plain' });
}
