import type { StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';

import {
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  type TestApp,
} from '../../../../../shell/__tests__/harness';
import type { QueryTab } from '../composables/tab-controller';
import feature from '../feature';
import catalog from '../locales/en.json';
import { queryTabs } from '../stores/query-tabs';

// Mounts the app with the query feature on the mock core and opens a fixture connection.

export { CONNECTION_IDS, memoryStorage, settle };

export async function mountQuery(
  options: {
    connectionId?: string;
    storage?: StorageLike;
    scenario?: 'default' | 'huge';
    open?: boolean;
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [{ feature, applet: 'database' }],
    catalogs: [catalog],
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.scenario ? { scenario: options.scenario } : {}),
  });
  if (options.open ?? true) await openAccepting(app, options.connectionId ?? CONNECTION_IDS.localSqlite);
  return app;
}

/** Opens a fixture connection, accepting SSH host keys once and typing a password when asked. */
export async function openAccepting(app: TestApp, id: string): Promise<void> {
  const client = app.shell.core.client;
  const off = client.on('prompt.request', (request) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptOnce' } as const)
        : ({ kind: 'secret', value: 'password', remember: false } as const);
    void client.prompts.respond({ promptId: request.promptId, response });
  });
  try {
    await openConnection(app, id);
  } finally {
    off();
  }
}

/** Runs `query.newTab` and returns the new tab's controller once its draft has loaded. */
export async function newTab(
  app: TestApp,
  args: { sql?: string; connectionId?: string; run?: boolean } = {},
): Promise<QueryTab> {
  const id = (await app.shell.commands.execute('query.newTab', args)) as string;
  return controller(id);
}

export async function controller(tabId: string): Promise<QueryTab> {
  const tab = queryTabs()?.get(tabId);
  if (!tab) throw new Error(`No query tab ${tabId}`);
  await tab.ready;
  await flushPromises();
  return tab;
}

/** Waits until `check` passes, polling every 10 ms. */
export async function until(check: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await settle(10);
  }
}

/** The text CodeMirror shows (its lines joined), for asserting what the editor displays. */
export function editorText(root: ParentNode = document): string {
  const lines = root.querySelectorAll('.cm-content .cm-line');
  return [...lines].map((line) => line.textContent ?? '').join('\n');
}
