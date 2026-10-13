import type { ObjectRef } from '@suite/contracts';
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
import tableBrowser from '../feature';
import catalog from '../locales/en.json';
import { useTableBrowserStore, type TableTabController } from '../stores/table-tabs';

// The table browser on the real shell and the mock core (spec 04 §4).

vi.setConfig({ testTimeout: 20_000 });

export { byTestId, CONNECTION_IDS, memoryStorage, settle, waitFor, type TestApp };

export const sqliteRef = (name: string, kind: ObjectRef['kind'] = 'table'): ObjectRef => ({
  connectionId: CONNECTION_IDS.localSqlite,
  database: 'main',
  schema: null,
  name,
  kind,
});

export async function mountTable(
  options: {
    storage?: StorageLike;
    features?: (FeatureDefinition | FeatureEntry)[];
    catalogs?: Record<string, unknown>[];
    scenario?: 'default' | 'huge';
    connectionId?: string;
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.scenario ? { scenario: options.scenario } : {}),
    features: [
      { feature: tableBrowser, applet: 'database' },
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
  await openConnection(app, options.connectionId ?? CONNECTION_IDS.localSqlite);
  return app;
}

/** Opens a table with the command and waits for its first page. */
export async function openTable(
  app: TestApp,
  ref: ObjectRef,
  extra: Record<string, unknown> = {},
): Promise<TableTabController> {
  const tabId = (await app.shell.commands.run('tableBrowser.open', { ref, ...extra }, 'api')) as string;
  // The first tab in a run compiles the grid lazily, which can take seconds on a busy machine.
  await waitFor('tableBrowser.tab', 15_000);
  const controller = await eventually(() => {
    const found = useTableBrowserStore().controller(tabId);
    if (!found?.result.value) throw new Error('no page yet');
    return found;
  });
  await settle();
  return controller;
}

/** Waits until `check` returns without throwing. */
export async function eventually<T>(check: () => T | Promise<T>, timeoutMs = 3000): Promise<T> {
  const started = Date.now();
  for (;;) {
    await flushPromises();
    try {
      return await check();
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
}

export async function click(id: string): Promise<void> {
  (await waitFor(id)).click();
  await settle();
}

export const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

/** happy-dom has no layout: give elements a box so the grid's virtualizer sees a window. */
export function useLayoutStub(): void {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
}

export { memoryStorage as storage };
