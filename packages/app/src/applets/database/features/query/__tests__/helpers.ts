import type { StorageLike } from '@suite/mock-core';
import type { RpcMessage } from '@suite/rpc';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  CONNECTION_IDS,
  memoryStorage,
  mountTestApp,
  openConnection,
  settle,
  waitFor as waitForTestId,
  type TestApp,
} from '#app/shell/__tests__/harness';
import type { FeatureDefinition } from '#app/shell/types';
import type { QueryTab } from '../composables/tab-controller';
import feature, { type NewTabArgs } from '../feature';
import catalog from '../locales/en.json';
import { queryTabs } from '../stores/query-tabs';

// Mounts the app with the query feature on the mock core and opens a fixture connection.

export { CONNECTION_IDS, memoryStorage, settle };

export async function mountQuery(
  options: {
    connectionId?: string;
    storage?: StorageLike;
    scenario?: 'default' | 'huge' | 'files';
    open?: boolean;
    /** Mounted beside the query feature. */
    features?: FeatureDefinition[];
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [{ feature, applet: 'database' }, ...(options.features ?? [])],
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
export async function newTab(app: TestApp, args: NewTabArgs = {}): Promise<QueryTab> {
  const id = (await app.shell.commands.execute('query.newTab', args)) as string;
  return controller(id);
}

export async function controller(tabId: string): Promise<QueryTab> {
  // A restored tab gets its controller only once its connection has reopened, which can lag on a busy machine.
  await until(() => queryTabs()?.get(tabId) !== undefined).catch(() => undefined);
  const tab = queryTabs()?.get(tabId);
  if (!tab) throw new Error(`No query tab ${tabId}`);
  await tab.ready;
  await flushPromises();
  return tab;
}

// Lazy tab components and CodeMirror can take seconds to load on a busy machine: wait generously.
const WAIT_MS = 15_000;
vi.setConfig({ testTimeout: 60_000 });

/** Resolves with the element once it appears. */
export const waitFor = (id: string, timeoutMs = WAIT_MS): Promise<HTMLElement> =>
  waitForTestId(id, timeoutMs);

/** Opens the query header's ··· menu (UI-4b): Run all, Explain, the AI actions, Format and Save. */
export async function openQueryMenu(): Promise<void> {
  (await waitFor('query.header.more')).click();
  await settle();
}

/** Waits until `check` passes, polling every 10 ms. */
export async function until(check: () => boolean, timeoutMs = WAIT_MS): Promise<void> {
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

/** Every request the window sends for a core method, by its params; `hold` keeps them from the core. */
export function watchRequests(
  target: TestApp,
  method: string,
  options: { hold?: boolean } = {},
): { params: Record<string, unknown>[]; cancels: number[] } {
  const seen = { params: [] as Record<string, unknown>[], cancels: [] as number[] };
  const ids = new Set<number>();
  const transport = target.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method) {
      seen.params.push(message.params as Record<string, unknown>);
      ids.add(message.id);
      if (options.hold) return;
    }
    if (message.t === 'cancel' && ids.has(message.id)) seen.cancels.push(message.id);
    send(message);
  };
  return seen;
}

/** The toasts the app showed, by kind and title (they aren't shown). */
export function watchToasts(target: TestApp): { kind: string; title: string }[] {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(target.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}
