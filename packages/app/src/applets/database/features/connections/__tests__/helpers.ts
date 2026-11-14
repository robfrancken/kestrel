import type { Settings } from '@suite/contracts';
import type { ScenarioName, StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';
import { vi } from 'vitest';

import type { FeatureEntry } from '#app/shell/registry';
import type { FeatureDefinition } from '#app/shell/types';
import { byTestId, mountTestApp, settle, waitFor, type TestApp } from '#app/shell/__tests__/harness';
import { listenForPrompts } from '../composables/prompts';
import feature from '../feature';
import catalog from '../locales/en.json';

vi.setConfig({ testTimeout: 30_000 });

// Mounts the app with the connections feature (and any extra test features) on a fresh mock core.

export { byTestId, settle, waitFor, type TestApp };
export { CONNECTION_IDS, GROUP_IDS } from '@suite/mock-core/testing';

export async function mountConnections(
  options: {
    storage?: StorageLike;
    extra?: (FeatureDefinition | FeatureEntry)[];
    catalogs?: Record<string, unknown>[];
    scenario?: ScenarioName;
    settings?: Partial<Settings>;
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [{ applet: 'database', feature }, ...(options.extra ?? [])],
    catalogs: [catalog, ...(options.catalogs ?? [])],
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.scenario ? { scenario: options.scenario } : {}),
    ...(options.settings ? { settings: options.settings } : {}),
  });
  try {
    // Lazy components load slowly while every test file transforms in parallel.
    await waitFor('connections.welcome', 15_000);
  } catch (error) {
    app.unmount();
    throw error;
  }
  await settle();
  return app;
}

/**
 * Records the core methods the app calls; methods in `fail` are sent with broken params, so the core rejects them.
 * (The typed client is a proxy, so calls are observed on the transport.)
 */
export function watchCalls(app: TestApp, fail: string[] = []): string[] {
  const methods: string[] = [];
  hookRequests(app, fail, (method) => methods.push(method));
  return methods;
}

/** Like watchCalls, with each request's params. The array fills in as requests go out. */
export function watchRequests(app: TestApp, fail: string[] = []): { method: string; params: unknown }[] {
  const calls: { method: string; params: unknown }[] = [];
  hookRequests(app, fail, (method, params) => calls.push({ method, params }));
  return calls;
}

function hookRequests(app: TestApp, fail: string[], record: (method: string, params: unknown) => void): void {
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') {
      record(message.method, message.params);
      if (fail.includes(message.method)) return send({ ...message, params: { broken: true } });
    }
    send(message);
  };
}

/** Answers some core methods in the feature's own client (FeatureContext.core), e.g. a weak secret store. */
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

/** Sets an input's value the way typing does. */
export async function type(el: HTMLElement | null, value: string): Promise<void> {
  if (!el) throw new Error('No element to type into');
  (el as HTMLInputElement).value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  await flushPromises();
}

export async function click(id: string): Promise<void> {
  const el = await waitFor(id);
  el.click();
  await settle();
}

export function key(el: Element, k: string, extra: KeyboardEventInit = {}): void {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
}

/** Opens a dropdown menu from its trigger with the keyboard, then picks an item by test id. */
export async function pickMenu(triggerId: string, itemId: string): Promise<void> {
  const trigger = await waitFor(triggerId);
  key(trigger, 'Enter');
  await settle();
  const item = await waitFor(itemId);
  item.click();
  await settle();
}

export const texts = (selector: string): string[] =>
  [...document.querySelectorAll<HTMLElement>(selector)].map((el) => el.textContent?.trim() ?? '');

export const visibleRows = (): string[] =>
  [...document.querySelectorAll<HTMLElement>('[data-testid^="connections.tree.row."]')].map(
    (el) => el.dataset.testid?.slice('connections.tree.row.'.length) ?? '',
  );

/**
 * Feeds `prompt.request` / `prompt.cancelled` to the feature's prompt listener directly: the mock core only sends
 * prompts to the window whose request caused them, and keyboard-interactive auth has no mock path.
 */
export function promptEvents(app: TestApp): { emit(event: string, payload: unknown): void; stop(): void } {
  const listeners = new Map<string, ((payload: unknown) => void)[]>();
  const ctx = app.shell.featureContext;
  const core = new Proxy(ctx.core, {
    get(target, prop: string) {
      if (prop === 'on')
        return (event: string, cb: (payload: unknown) => void) => {
          listeners.set(event, [...(listeners.get(event) ?? []), cb]);
          return () => undefined;
        };
      return Reflect.get(target, prop) as unknown;
    },
  });
  const stop = listenForPrompts({ ...ctx, core });
  return {
    emit: (event, payload) => {
      for (const cb of listeners.get(event) ?? []) cb(payload);
    },
    stop,
  };
}

/** Opens the connection form's "More" fold (UI-4a): the port, TLS, safe mode, group and colour, startup and pre-connect. */
export async function openMore(): Promise<void> {
  const toggle = await waitFor('connections.form.more.toggle');
  if (toggle.getAttribute('aria-expanded') !== 'true') await click('connections.form.more.toggle');
}

/** Shows every engine in the connection form, past the four common ones (UI-4a). */
export async function allEngines(): Promise<void> {
  if (byTestId('connections.form.engine.more')) await click('connections.form.engine.more');
}
