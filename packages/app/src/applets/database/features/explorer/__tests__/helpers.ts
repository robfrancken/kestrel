import type { StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { afterEach, beforeEach, vi } from 'vitest';

import type { FeatureEntry } from '../../../../../shell/registry';
import { fixtureCatalog, fixtureFeature } from '../../../../../shell/__tests__/fixtures/everything';
import {
  byTestId,
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '../../../../../shell/__tests__/harness';
import type { FeatureDefinition } from '../../../../../shell/types';
import explorer from '../feature';
import catalog from '../locales/en.json';

// The explorer on the real shell and the mock core (spec 04 §4).

// These tests mount the whole app; in a full parallel run the first one in a file also compiles the lazily loaded
// components, which can pass Vitest's 5 s default on a busy machine.
vi.setConfig({ testTimeout: 20_000 });

export { byTestId, CONNECTION_IDS, memoryStorage, openConnection, settle, waitFor, type TestApp };

export async function mountExplorer(
  options: {
    storage?: StorageLike;
    features?: (FeatureDefinition | FeatureEntry)[];
    catalogs?: Record<string, unknown>[];
    scenario?: 'default' | 'huge';
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.scenario ? { scenario: options.scenario } : {}),
    features: [
      { feature: explorer, applet: 'database' },
      { feature: fixtureFeature, applet: 'database' },
      ...(options.features ?? []),
    ],
    catalogs: [catalog, fixtureCatalog, ...(options.catalogs ?? [])],
  });
  // prod-eu goes through SSH hops whose host keys the mock doesn't know yet: accept them, as a user would.
  const client = app.shell.core.client;
  client.on('prompt.request', (request) => {
    const response =
      request.kind === 'hostKey'
        ? { kind: 'hostKey' as const, decision: 'acceptOnce' as const }
        : request.kind === 'secret'
          ? { kind: 'secret' as const, value: 'secret', remember: false }
          : request.kind === 'keyboardInteractive'
            ? { kind: 'keyboardInteractive' as const, answers: request.prompts.map(() => '') }
            : { kind: 'confirm' as const, confirmed: true };
    void client.prompts.respond({ promptId: request.promptId, response });
  });
  return app;
}

/** Opens a connection and waits for the explorer panel to load its top level. */
export async function openInExplorer(app: TestApp, connectionId: string): Promise<void> {
  await openConnection(app, connectionId);
  // The panel is one of those lazily loaded components: allow more than the harness's 2 s for the first one.
  await waitFor('explorer.panel', 10_000);
  await settle();
}

export const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};

/** Mod is Ctrl in happy-dom (its user agent isn't a Mac). */
export const mod = (letter: string): void =>
  key(letter, { code: `Key${letter.toUpperCase()}`, ctrlKey: true });

export const testIds = (prefix: string): string[] =>
  [...document.querySelectorAll(`[data-testid^="${prefix}"]`)].map(
    (el) => el.getAttribute('data-testid') ?? '',
  );

export async function typeInto(id: string, value: string): Promise<void> {
  const input = (await waitFor(id)) as HTMLInputElement;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await flushPromises();
}

export async function click(id: string): Promise<void> {
  (await waitFor(id)).click();
  await settle();
}

/** Waits until `check` passes (debounced and asynchronous work). */
export async function eventually(check: () => void | Promise<void>, timeoutMs = 2000): Promise<void> {
  const started = Date.now();
  for (;;) {
    await flushPromises();
    try {
      await check();
      return;
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

/** happy-dom has no layout: give elements a 260 × 2000 px box (the fixture schemas fit; 10,000 rows don't) so the tree's virtualizer sees a window. */
export function useLayoutStub(): void {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(2000);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(260);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
}
