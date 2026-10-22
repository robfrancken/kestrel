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
import type { ExecutionConfirmRequest } from '#app/shell/types';
import type { UsersTab } from '../composables/tab';
import feature from '../feature';
import catalog from '../locales/en.json';
import { findUsersTab } from '../stores/users';

// Mounts the app with the Users & roles feature on the mock core and opens a fixture connection (WP 5.11 plan,
// PR 5). The safety feature isn't mounted: a test stands in for its confirmation and records what it was asked.

export { CONNECTION_IDS, settle, waitFor };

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

export async function mountUsers(connectionId: string = CONNECTION_IDS.prodEu): Promise<TestApp> {
  // happy-dom lays nothing out: the virtualisers read their scroller's size from offsetHeight.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  const app = await mountTestApp({ features: [{ feature, applet: 'database' }], catalogs: [catalog] });
  await openAccepting(app, connectionId);
  return app;
}

export async function until(check: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('timed out');
    await settle(10);
  }
}

/** Opens the connection's Users & roles tab and waits for its accounts. */
export async function openUsers(app: TestApp, args?: unknown): Promise<UsersTab> {
  const id = (await app.shell.commands.execute('users.open', args)) as string;
  await waitFor('users.tab', 5000);
  const tab = findUsersTab(id);
  if (!tab) throw new Error('expected the tab state');
  await until(() => tab.principals.value !== null);
  await flushPromises();
  return tab;
}

/** Stands in for the safety feature's confirmation, answering `answer` and recording each request. */
export function stubConfirm(app: TestApp, answer: boolean): ExecutionConfirmRequest[] {
  const asked: ExecutionConfirmRequest[] = [];
  app.shell.services.register('executionConfirm', {
    confirm: (request) => {
      asked.push(request);
      return Promise.resolve(answer);
    },
  });
  return asked;
}

export const byTestId = (id: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`),
];
export const one = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!found) throw new Error(`no ${id}`);
  return found;
};
export const rowOf = (name: string): HTMLElement | null =>
  byTestId('users.list.row').find((row) => row.textContent?.includes(name)) ?? null;
