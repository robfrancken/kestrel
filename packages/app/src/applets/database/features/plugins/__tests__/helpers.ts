import type { ScenarioName } from '@suite/mock-core';
import { vi } from 'vitest';

import {
  byTestId,
  mountTestApp,
  renderBefore,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import DriversSection from '../components/DriversSection.vue';
import feature from '../feature';
import catalog from '../locales/en.json';

// Mounts the app with the plugins feature on the mock core, and the Drivers section in the app's context, as Settings
// shows it.

vi.setConfig({ testTimeout: 30_000 });

export { byTestId, settle, waitFor, type TestApp };
export const text = catalog.plugins;

export interface Mounted {
  app: TestApp;
  /** The core requests the app sent, in order; fills in as they go out. */
  requests: { method: string; params: unknown }[];
  /** Renders the Drivers section and waits for its rows. */
  open(): Promise<void>;
  unmount(): void;
}

export async function mountApp(scenario: ScenarioName = 'plugins'): Promise<Mounted> {
  const app = await mountTestApp({
    features: [{ applet: 'database', feature }],
    catalogs: [catalog],
    scenario,
  });
  const requests: Mounted['requests'] = [];
  const transport = app.transport();
  const send = transport.send.bind(transport);
  transport.send = (message) => {
    if (message.t === 'req') requests.push({ method: message.method, params: message.params });
    send(message);
  };
  let close: (() => void) | null = null;
  return {
    app,
    requests,
    async open() {
      close = renderBefore(app, DriversSection, {});
      await waitFor('plugins.tabs', 10_000);
      await settle();
    },
    unmount() {
      close?.();
      app.unmount();
    },
  };
}

/** Answers some core methods in the feature's client (FeatureContext.core) instead of the mock. */
export function overrideCore(app: TestApp, answers: Record<string, (params: unknown) => unknown>): void {
  const ctx = app.shell.featureContext;
  const real = ctx.core;
  ctx.core = new Proxy(real, {
    get(target, namespace: string) {
      const value: unknown = Reflect.get(target, namespace);
      // The client's namespaces are proxies that may be callable.
      if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return value;
      return new Proxy(value, {
        get(inner, method: string) {
          const answer = answers[`${namespace}.${method}`];
          if (answer) return (params: unknown) => Promise.resolve().then(() => answer(params));
          return Reflect.get(inner, method) as unknown;
        },
      });
    },
  });
}

export const textOf = (id: string): string => byTestId(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

export async function click(id: string): Promise<void> {
  const el = byTestId(id);
  if (!el) throw new Error(`No element with data-testid="${id}"`);
  el.click();
  await settle();
}

/** Waits until `check` stops throwing. */
export async function eventually(check: () => void, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() - started > timeoutMs) throw error;
      await settle(10);
    }
  }
}

/** Shows a tab: reka-ui's tabs switch on mousedown, not click. */
export async function showTab(tab: 'installed' | 'available'): Promise<void> {
  const trigger = await waitFor(`plugins.tab.${tab}`);
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
  await settle();
}
