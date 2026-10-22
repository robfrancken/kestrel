import type { RpcMessage } from '@suite/rpc';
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
import type { FeatureEntry } from '#app/shell/registry';
import { defineFeature, type CommandDefinition } from '#app/shell/types';
import feature from '../feature';
import catalog from '../locales/en.json';
import { SCHEMA_DIFF_TAB, type SchemaDiffPayload } from '../types';

// Shared set-up for the Schema diff tab's tests: the real shell on the mock core with this feature, a fixture
// connection open, and spies on what the window sends.

export { byTestId, CONNECTION_IDS, settle, waitFor, type TestApp };

export async function mountDiff(
  connectionId: string = CONNECTION_IDS.localSqlite,
  options: {
    stubs?: CommandDefinition<unknown>[];
    scenario?: NonNullable<Parameters<typeof mountTestApp>[0]>['scenario'];
  } = {},
): Promise<TestApp> {
  // happy-dom lays nothing out: the tree's virtualiser reads its scroller's size from offsetHeight.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(600);
  const features: FeatureEntry[] = [{ feature, applet: 'database' }];
  if (options.stubs?.length)
    features.push({ feature: defineFeature({ id: 'stubs', commands: options.stubs }), applet: null });
  const app = await mountTestApp({
    features,
    catalogs: [catalog],
    ...(options.scenario ? { scenario: options.scenario } : {}),
  });
  answerPrompts(app);
  await openConnection(app, connectionId);
  return app;
}

/** Accepts host keys and answers password prompts, as a user connecting to prod-eu would. */
function answerPrompts(app: TestApp): void {
  const core = app.shell.featureContext.core;
  core.on('prompt.request', (request) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptOnce' } as const)
        : ({ kind: 'secret', value: 'secret', remember: false } as const);
    void core.prompts.respond({ promptId: request.promptId, response });
  });
}

export const run = (app: TestApp, id: string, args?: unknown) => app.shell.commands.execute(id, args);

/** Opens the Schema diff tab for the active connection and waits for it. */
export async function openTab(app: TestApp, args?: unknown): Promise<string> {
  const id = (await run(app, 'schemaDiff.open', args)) as string;
  await waitFor('schemaDiff.tab');
  return id;
}

/** Compares, and waits until the tree shows the result. */
export async function compared(app: TestApp): Promise<void> {
  await run(app, 'schemaDiff.compare');
  await waitFor('schemaDiff.tree');
  await settle(200);
}

export const payloadOf = (app: TestApp): SchemaDiffPayload => {
  const tab = app.shell.tabs.active();
  if (tab?.type !== SCHEMA_DIFF_TAB) throw new Error('The Schema diff tab is not active');
  return tab.payload as SchemaDiffPayload;
};

/** Every request the window sends for a core method, by its params. */
export function watchRequests(app: TestApp, method: string): Record<string, unknown>[] {
  const seen: Record<string, unknown>[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message: RpcMessage) => {
    if (message.t === 'req' && message.method === method)
      seen.push(message.params as Record<string, unknown>);
    send(message);
  };
  return seen;
}

/** The toasts the app showed, by kind and title (they aren't shown). */
export function watchToasts(app: TestApp): { kind: string; title: string }[] {
  const shown: { kind: string; title: string }[] = [];
  vi.spyOn(app.shell.toasts, 'show').mockImplementation((options) => {
    shown.push({ kind: options.kind, title: options.title });
  });
  return shown;
}
