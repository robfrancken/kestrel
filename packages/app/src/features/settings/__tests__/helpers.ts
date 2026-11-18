import type { MenuModel, PreloadApi } from '@suite/contracts';
import { createMockCore, type MockCore } from '@suite/mock-core/testing';
import { createMemoryPair, type CoreClient, type RpcMessage, type RpcTransport } from '@suite/rpc';
import type { ScenarioName, StorageLike } from '@suite/mock-core';
import { vi } from 'vitest';

import { fixtureCatalog, fixtureFeature } from '#app/shell/__tests__/fixtures/everything';
import {
  byTestId,
  memoryStorage,
  mountTestApp,
  settle,
  waitFor,
  type TestApp,
} from '#app/shell/__tests__/harness';
import { mountApp, type MountedApp } from '#app/shell/mount';
import type { FeatureDefinition } from '#app/shell/types';
import settingsFeature from '../feature';
import settingsCatalog from '../locales/en.json';

// Mounts the real shell on the mock core with the settings feature (and the shell's fixture feature, whose
// `fixture.settings` section shows that other features' sections are listed).

export { byTestId, settle, waitFor };

// These tests mount the whole shell and open lazily loaded sections: about a second each alone, more than Vitest's
// 5 s default in a busy full run.
vi.setConfig({ testTimeout: 30_000 });

type AppInfo = Awaited<ReturnType<CoreClient['app']['info']>>;

export async function mountSettingsApp(
  options: {
    features?: FeatureDefinition[];
    catalogs?: Record<string, unknown>[];
    storage?: StorageLike;
    preload?: PreloadApi | null;
  } = {},
): Promise<TestApp> {
  return mountTestApp({
    features: [settingsFeature, fixtureFeature, ...(options.features ?? [])],
    catalogs: [settingsCatalog, fixtureCatalog, ...(options.catalogs ?? [])],
    ...(options.storage ? { storage: options.storage } : {}),
    ...(options.preload !== undefined ? { preload: options.preload } : {}),
  });
}

/**
 * Opens the settings view through its command and waits for it, and for the section's rows when one is named; then
 * opens the page's "More" folds, so every row shows. The view loads lazily, which is slow the first time in a file.
 */
export async function openSettings(app: Pick<MountedApp, 'shell'>, section?: string): Promise<HTMLElement> {
  await app.shell.commands.execute('settings.open', section === undefined ? {} : { section });
  const view = await waitFor('settings.view', 10_000);
  // A section with its own component loads it lazily (General, History, …): wait for its first setting row.
  if (section !== undefined) {
    const started = Date.now();
    while (
      Date.now() - started < 3000 &&
      !byTestId(`settings.section.${section}`)?.querySelector('[data-setting-key]')
    )
      await settle(10);
  }
  await openFolds();
  return view;
}

/** Opens every closed "More: …" fold on the page. */
export async function openFolds(): Promise<void> {
  for (const toggle of document.querySelectorAll<HTMLElement>(
    '[data-testid$=".more.toggle"][aria-expanded="false"]',
  ))
    toggle.click();
  await settle();
}

export const key = (k: string, extra: Partial<KeyboardEventInit> & { code?: string } = {}): void => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
};

/** Sets an input's or select's value and fires the events Vue listens to. */
export async function typeInto(el: HTMLElement | null, value: string, commit = true): Promise<void> {
  if (!(
    el instanceof HTMLInputElement ||
    el instanceof HTMLSelectElement ||
    el instanceof HTMLTextAreaElement
  ))
    throw new Error('not an input');
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  if (commit) el.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
}

export function resetDocument(): void {
  document.documentElement.className = '';
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-density');
  document.documentElement.removeAttribute('data-theme');
}

/** A preload API that records what the app sends to the main process. */
export function fakePreload(platform: PreloadApi['platform'] = 'linux'): {
  preload: PreloadApi;
  models: MenuModel[];
  revealed: string[];
} {
  const models: MenuModel[] = [];
  const revealed: string[] = [];
  const nothing = () => () => undefined;
  const preload: PreloadApi = {
    platform,
    versions: { app: '0', electron: '0', chrome: '0', node: '0' },
    windowId: 'w-test',
    isTestBuild: true,
    connectCore: () => Promise.reject(new Error('unused')),
    onCoreRestart: nothing,
    dialogs: {
      openFile: () => Promise.resolve(null),
      saveFile: () => Promise.resolve(null),
      openDirectory: () => Promise.resolve(null),
    },
    shell: { openExternal: () => Promise.resolve(), showItemInFolder: (path) => void revealed.push(path) },
    menu: { setModel: (model) => void models.push(model), onCommand: nothing },
    window: {
      setAccent: () => undefined,
      setBackground: () => undefined,
      setTitle: () => undefined,
      newWindow: () => undefined,
      close: () => undefined,
      onOpenRequest: nothing,
    },
  };
  return { preload, models, revealed };
}

/**
 * Mounts the app with the settings feature on a mock core whose `app.info` answer is patched, to show a secret
 * storage the mock never reports (the Linux fallback).
 */
export async function mountWithAppInfo(
  patch: Partial<AppInfo>,
  preload: PreloadApi | null = null,
): Promise<MountedApp> {
  const mock = createMockCore({ scenario: 'default', storage: memoryStorage(), validateResults: true });
  const el = document.createElement('div');
  document.body.append(el);
  const patched = (transport: RpcTransport): RpcTransport => {
    const infoRequests = new Set<number>();
    return {
      send(message: RpcMessage) {
        if (message.t === 'req' && message.method === 'app.info') infoRequests.add(message.id);
        transport.send(message);
      },
      onMessage: (listener) =>
        transport.onMessage((raw) => {
          const message = raw as RpcMessage;
          if (message.t === 'res' && message.ok && infoRequests.delete(message.id))
            listener({ ...message, result: { ...(message.result as AppInfo), ...patch } });
          else listener(raw);
        }),
      ...(transport.onClose ? { onClose: transport.onClose.bind(transport) } : {}),
      close: () => transport.close(),
    };
  };
  const mounted = await mountApp(el, {
    connector: () => {
      const [client, server] = createMemoryPair();
      mock.connect(server);
      return Promise.resolve(patched(client));
    },
    preload,
    features: [settingsFeature],
    catalogs: [settingsCatalog],
  });
  await settle();
  return {
    ...mounted,
    unmount() {
      mounted.unmount();
      mock.close();
      el.remove();
    },
  };
}

/** The app with the settings feature on a mock core in `scenario` (the shell harness offers only two scenarios). */
export async function mountOnScenario(
  scenario: ScenarioName,
  preload: PreloadApi | null = null,
): Promise<MountedApp & { mock: MockCore }> {
  const mock = createMockCore({ scenario, storage: memoryStorage(), validateResults: true });
  const el = document.createElement('div');
  document.body.append(el);
  const mounted = await mountApp(el, {
    connector: () => {
      const [client, server] = createMemoryPair();
      mock.connect(server);
      return Promise.resolve(client);
    },
    preload,
    features: [settingsFeature],
    catalogs: [settingsCatalog],
  });
  await settle();
  return {
    ...mounted,
    mock,
    unmount() {
      mounted.unmount();
      mock.close();
      el.remove();
    },
  };
}
