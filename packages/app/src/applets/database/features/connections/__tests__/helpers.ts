import type { StorageLike } from '@suite/mock-core';
import { flushPromises } from '@vue/test-utils';

import type { FeatureEntry } from '../../../../../shell/registry';
import type { FeatureDefinition } from '../../../../../shell/types';
import {
  byTestId,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '../../../../../shell/__tests__/harness';
import feature from '../feature';
import catalog from '../locales/en.json';

// Mounts the app with the connections feature (and any extra test features) on a fresh mock core.

export { byTestId, settle, waitFor, type TestApp };
export { CONNECTION_IDS, GROUP_IDS } from '@suite/mock-core/testing';

export async function mountConnections(
  options: {
    storage?: StorageLike;
    extra?: (FeatureDefinition | FeatureEntry)[];
    catalogs?: Record<string, unknown>[];
  } = {},
): Promise<TestApp> {
  const app = await mountTestApp({
    features: [{ applet: 'database', feature }, ...(options.extra ?? [])],
    catalogs: [catalog, ...(options.catalogs ?? [])],
    ...(options.storage ? { storage: options.storage } : {}),
  });
  await waitFor('connections.welcome');
  await settle();
  return app;
}

/**
 * Records the core methods the app calls; methods in `fail` are sent with broken params, so the core rejects them.
 * (The typed client is a proxy, so calls are observed on the transport.)
 */
export function watchCalls(app: TestApp, fail: string[] = []): string[] {
  const calls: string[] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') {
      calls.push(message.method);
      if (fail.includes(message.method)) return send({ ...message, params: { broken: true } });
    }
    send(message);
  };
  return calls;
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
