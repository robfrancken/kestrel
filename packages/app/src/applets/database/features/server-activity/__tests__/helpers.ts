import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature, type CommandDefinition } from '#app/shell/types';
import type { ActivityTab } from '../composables/tab';
import feature from '../feature';
import catalog from '../locales/en.json';
import { findActivityTab } from '../stores/activity';

// Mounts the app with the Server activity feature on the mock core, a stand-in for the commands it calls in other
// features (query.newTab, explorer.reveal), and opens a fixture connection.

export { CONNECTION_IDS, settle, waitFor };

export interface ActivityApp extends TestApp {
  /** What the stand-in commands were called with, by command id. */
  calls: Map<string, unknown[]>;
}

/** query.newTab and explorer.reveal (and `more`'s ids, for a hand-off), recording their arguments. */
function standIns(calls: Map<string, unknown[]>, more: readonly string[]) {
  const record = (id: string) => (args: unknown) => void calls.set(id, [...(calls.get(id) ?? []), args]);
  const commands: CommandDefinition<unknown>[] = ['query.newTab', 'explorer.reveal', ...more].map((id) => ({
    id,
    title: 'serverActivity.tab.title',
    run: record(id),
  }));
  return defineFeature({ id: 'stand-ins', commands });
}

/** Opens a fixture connection, accepting SSH host keys once and typing a password when asked. */
async function openAccepting(app: TestApp, id: string): Promise<void> {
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

export async function mountActivity(
  connectionId: string = CONNECTION_IDS.prodEu,
  options: { scenario?: 'default' | 'slow' | 'projects'; standIns?: readonly string[] } = {},
): Promise<ActivityApp> {
  // happy-dom lays nothing out: the virtualisers read their scroller's size from offsetHeight.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  const calls = new Map<string, unknown[]>();
  const app = await mountTestApp({
    features: [
      { feature, applet: 'database' },
      { feature: standIns(calls, options.standIns ?? []), applet: 'database' },
    ],
    catalogs: [catalog],
    ...(options.scenario ? { scenario: options.scenario } : {}),
  });
  await openAccepting(app, connectionId);
  return Object.assign(app, { calls });
}

/** Opens the connection's Server activity tab and waits for its sessions. */
export async function openActivity(app: TestApp): Promise<ActivityTab> {
  const id = (await app.shell.commands.execute('serverActivity.open')) as string;
  await waitFor('serverActivity.tab', 5000);
  const tab = findActivityTab(id);
  if (!tab) throw new Error('expected the tab state');
  await until(() => tab.sessions.value !== null);
  await flushPromises();
  return tab;
}

export async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await settle(10);
  }
}

export const rowOf = (id: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-testid="serverActivity.sessions.row"][data-process-id="${id}"]`);
