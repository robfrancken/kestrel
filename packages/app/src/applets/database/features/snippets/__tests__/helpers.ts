import type { Snippet } from '@suite/contracts';
import { vi } from 'vitest';

import {
  byTestId,
  CONNECTION_IDS,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { defineFeature } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';

// The snippets feature on the mock core, beside a stand-in for the query feature's query.insertSnippet.

export const CONNECTION = CONNECTION_IDS.localSqlite;

export const snippet = (id: string, extra: Partial<Snippet> = {}): Snippet => ({
  id,
  name: `Snippet ${id}`,
  prefix: id,
  description: '',
  body: `SELECT '${id}'`,
  connectionId: null,
  ...extra,
});

export const inserted: unknown[] = [];
const queryStandIn = defineFeature({
  id: 'query-test',
  commands: [
    {
      id: 'query.insertSnippet',
      title: 'query.insertSnippet',
      palette: false,
      run: (args: unknown) => void inserted.push(args),
    },
  ],
});

/** `queryEditor: false` leaves out the query stand-in, so query.insertSnippet doesn't exist. */
export async function mountSnippets(library: Snippet[] = [], { queryEditor = true } = {}): Promise<TestApp> {
  inserted.length = 0;
  const app = await mountTestApp({
    features: [
      { feature, applet: 'database' },
      ...(queryEditor ? [{ feature: queryStandIn, applet: 'database' as const }] : []),
    ],
    catalogs: [catalog],
    settings: { 'snippets.library': library },
  });
  await openConnection(app, CONNECTION);
  return app;
}

export async function openPanel(app: TestApp): Promise<HTMLElement> {
  await app.shell.featureContext.commands.execute('snippets.show');
  return waitFor('snippets.panel');
}

export const libraryOf = async (app: TestApp): Promise<Snippet[]> =>
  (await app.shell.core.client.settings.get())['snippets.library'];

export async function type(testId: string, value: string): Promise<void> {
  const input = (await waitFor(testId)) as HTMLInputElement | HTMLTextAreaElement;
  input.value = value;
  input.dispatchEvent(new Event('input'));
  await settle();
}

export async function choose(testId: string, value: string): Promise<void> {
  const select = (await waitFor(testId)) as HTMLSelectElement;
  select.value = value;
  select.dispatchEvent(new Event('change'));
  await settle();
}

export async function click(testId: string): Promise<void> {
  (await waitFor(testId)).click();
  await settle();
}

export async function key(testId: string, keyName: string, init: KeyboardEventInit = {}): Promise<void> {
  (await waitFor(testId)).dispatchEvent(
    new KeyboardEvent('keydown', { key: keyName, bubbles: true, ...init }),
  );
  await settle();
}

/** Resolves once `check` holds, polling. */
export async function until(check: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await settle(10);
  }
}

export const text = (testId: string): string => byTestId(testId)?.textContent ?? '';

export const toastsOf = (app: TestApp) => vi.spyOn(app.shell.featureContext.toasts, 'show');
