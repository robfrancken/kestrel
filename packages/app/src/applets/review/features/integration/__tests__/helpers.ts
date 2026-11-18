import { PROJECT_IDS } from '@suite/mock-core/testing';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  settle,
  waitFor as waitForElement,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { discoverApplets, discoverFeatureLocales, discoverFeatures } from '#app/shell/registry';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the whole app (every applet and feature, from discovery) on the mock core's `review` scenario: ana signed in
// to github.com; acme/shop with #128 (review requested), #131 (a fork, approved two commits ago), #132 and #134; acme/docs'
// #12, retargeted after ana's Approve; #120 merged as e1e2e3f with an approval. `review-empty` is signed out. The app
// stays on Home, where it opens.

export { byTestId, settle, PROJECT_IDS, type TestApp };

export async function mountIntegration(
  options: { scenario?: 'review' | 'review-empty'; project?: boolean } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    applets: discoverApplets(),
    features: discoverFeatures(),
    catalogs: discoverFeatureLocales(),
    scenario: options.scenario ?? 'review',
  });
  if (options.project !== false && options.scenario !== 'review-empty')
    app.shell.workspace.setActiveProject({ projectId: PROJECT_IDS.shop, environmentKey: 'local' });
  // Every feature's overlays load lazily: let them finish before a test can end.
  await settle(200);
  return app;
}

// Lazy components and the core's calls behind them can take a while in a busy full run.
const WAIT_MS = 10_000;

export const waitFor = (id: string, timeoutMs = WAIT_MS): Promise<HTMLElement> =>
  waitForElement(id, timeoutMs);

export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out');
    await settle(10);
  }
}

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await flushPromises();
}

/** A full SHA from a fixture's short one, as the mock pads them. */
export const fixtureSha = (prefix: string): string => prefix.padEnd(40, '0');
