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
import { layoutDiagram } from '../layout/layout';
import { runLayout } from '../layout/runner';
import feature from '../feature';
import catalog from '../locales/en.json';

// Shared set-up for the ER diagram's tests: the real shell on the mock core's `erDiagram` scenario with this feature,
// prod-eu open (schema `app`: 300 tables), and the layout on the main thread (happy-dom has no module workers).

export { byTestId, CONNECTION_IDS, settle, waitFor, type TestApp };

/** The layout without a worker, as the tab falls back to it. */
export const inlineLayout: typeof runLayout = (input, signal) =>
  runLayout(input, signal, {
    createWorker: () => {
      throw new Error('No workers here');
    },
    inline: () => Promise.resolve(layoutDiagram),
  });

export async function mountDiagram(
  options: {
    stubs?: CommandDefinition<unknown>[];
    scenario?: NonNullable<Parameters<typeof mountTestApp>[0]>['scenario'];
    connectionId?: string;
  } = {},
): Promise<TestApp> {
  // happy-dom lays nothing out: the canvas and the list read their size from these.
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(1200);
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
  // The tab's own worker can't load in happy-dom; without the constructor it lays out inline at once.
  vi.stubGlobal('Worker', undefined);
  const features: FeatureEntry[] = [{ feature, applet: 'database' }];
  if (options.stubs?.length)
    features.push({ feature: defineFeature({ id: 'stubs', commands: options.stubs }), applet: null });
  const app = await mountTestApp({
    features,
    catalogs: [catalog],
    scenario: options.scenario ?? 'erDiagram',
  });
  const core = app.shell.featureContext.core;
  core.on('prompt.request', (request) => {
    const response =
      request.kind === 'hostKey'
        ? ({ kind: 'hostKey', decision: 'acceptOnce' } as const)
        : ({ kind: 'secret', value: 'secret', remember: false } as const);
    void core.prompts.respond({ promptId: request.promptId, response });
  });
  await openConnection(app, options.connectionId ?? CONNECTION_IDS.prodEu);
  return app;
}

export const run = (app: TestApp, id: string, args?: unknown) => app.shell.commands.execute(id, args);

/** The explorer's ref of a schema node, a database node or a table in `shop`. */
export const ref = {
  schema: (name: string) => ({
    connectionId: CONNECTION_IDS.prodEu,
    database: 'shop',
    schema: null,
    name,
    kind: 'schema' as const,
  }),
  table: (name: string, schema = 'app') => ({
    connectionId: CONNECTION_IDS.prodEu,
    database: 'shop',
    schema,
    name,
    kind: 'table' as const,
  }),
};
