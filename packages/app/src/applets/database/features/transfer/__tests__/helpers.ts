import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  openConnection,
  settle,
  waitFor,
  type TestApp,
} from '../../../../../shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the app with the transfer feature on a fresh mock core, with a connection open (the feature's dialogs live
// in the workspace, which shows once a connection is open).

export { byTestId, settle, waitFor, type TestApp };
export { CONNECTION_IDS } from '@suite/mock-core/testing';

/** Opens a fixture connection, accepting SSH host keys once (prod-eu) and typing a password (dev-maria asks). */
async function openAccepting(app: TestApp, id: string): Promise<void> {
  const client = app.shell.core.client;
  const off = client.on('prompt.request', (request) => {
    if (request.kind === 'hostKey')
      void client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'hostKey', decision: 'acceptOnce' },
      });
    else if (request.kind === 'secret')
      void client.prompts.respond({
        promptId: request.promptId,
        response: { kind: 'secret', value: 'password', remember: false },
      });
  });
  try {
    await openConnection(app, id);
  } finally {
    off();
  }
}

export async function mountTransfer(connectionId: string): Promise<TestApp> {
  const app = await mountTestApp({ features: [{ applet: 'database', feature }], catalogs: [catalog] });
  try {
    await openAccepting(app, connectionId);
    await waitFor('transfer.overlay', 15_000);
  } catch (error) {
    app.unmount();
    throw error;
  }
  await settle();
  return app;
}

export const run = (app: TestApp, id: string, args?: unknown): Promise<unknown> =>
  app.shell.featureContext.commands.execute(id, args);

/** Records each core request's method and params as it goes out. */
export function watchRequests(app: TestApp): { method: string; params: unknown }[] {
  const calls: { method: string; params: unknown }[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') calls.push({ method: message.method, params: message.params });
    send(message);
  };
  return calls;
}

export const paramsOf = (calls: { method: string; params: unknown }[], method: string): unknown[] =>
  calls.filter((c) => c.method === method).map((c) => c.params);

/** Sets an input's or select's value the way typing or picking does. */
export async function type(id: string, value: string): Promise<void> {
  const el = (await waitFor(id)) as HTMLInputElement | HTMLSelectElement;
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

export async function click(id: string): Promise<void> {
  const el = await waitFor(id);
  el.click();
  await settle();
}

export const text = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

export const all = (prefix: string): HTMLElement[] => [
  ...document.querySelectorAll<HTMLElement>(`[data-testid^="${prefix}"]`),
];

export const checked = (id: string): string | null => byTestId(id)?.getAttribute('aria-checked') ?? null;

/** Answers some core methods in the feature's own client (FeatureContext.core), e.g. a missing tool. */
export function overrideCore(
  app: TestApp,
  answers: Record<string, (params: unknown) => unknown>,
): () => void {
  const ctx = app.shell.featureContext;
  const real = ctx.core;
  const wrap = (target: object, path: string): unknown =>
    new Proxy(target, {
      get(obj, prop: string) {
        const name = path === '' ? prop : `${path}.${prop}`;
        const answer = answers[name];
        if (answer) return (params: unknown) => Promise.resolve().then(() => answer(params));
        const value: unknown = Reflect.get(obj, prop);
        return value !== null && (typeof value === 'object' || typeof value === 'function') && path === ''
          ? wrap(value, name)
          : value;
      },
    });
  ctx.core = wrap(real, '') as typeof real;
  return () => {
    ctx.core = real;
  };
}
