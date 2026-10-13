import { suiteError } from '@suite/contracts';
import type { PreloadApi } from '@suite/contracts';
import type { ScenarioName, StorageLike } from '@suite/mock-core';
import { createMemoryPair, messagePortTransport, type RpcTransport } from '@suite/rpc';
import { createPinia } from 'pinia';
import { createApp, type App as VueApp } from 'vue';

import App from '../App.vue';
import { createBrowserPlatform, createElectronPlatform } from '../platform';
import type { CoreConnector } from '../services/core';
import { discoverApplets, discoverFeatureLocales, discoverFeatures, type FeatureEntry } from './registry';
import { createShell, type Shell } from './shell';
import type { AppletDefinition, FeatureDefinition } from './types';
import { SHELL_KEY } from './use-shell';

// mountApp (WP 0.4 item 1): under Electron the core comes through `window.suite.connectCore()`; in a browser,
// through the mock core with `?scenario=` (spec 03 §13). Tests and the desktop renderer may pass their own.

export interface MountOptions {
  /** A ready transport to the core. It can't be reopened, so a dropped transport stays dropped. */
  transport?: RpcTransport;
  /** Opens a transport to the core, again after each restart. Wins over `transport`. */
  connector?: CoreConnector;
  /** The preload API; default `window.suite` when present. null forces browser mode. */
  preload?: PreloadApi | null;
  /** Mock mode: the fixture set. Default: `?scenario=` in the URL, else `default`. */
  scenario?: ScenarioName;
  /** Mock mode: where the mock persists. Default `localStorage` when available. */
  storage?: StorageLike | null;
  /** Replaces applet discovery (tests). */
  applets?: AppletDefinition[];
  /** Replaces feature discovery (tests). */
  features?: (FeatureDefinition | FeatureEntry)[];
  /** Replaces locale discovery (tests). */
  catalogs?: Record<string, unknown>[];
  /** Validate every core result (tests). */
  validateResults?: boolean;
  /** The connection this window opens (spec 01 §5.1, "Open in new window"). Default: `?connectionId=` in the URL. */
  connectionId?: string | null;
}

export interface MountedApp {
  shell: Shell;
  app: VueApp;
  unmount(): void;
}

function browserStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

async function mockConnector(options: MountOptions): Promise<CoreConnector> {
  const { createMockCore, scenarioFromSearch } = await import('@suite/mock-core');
  const mock = createMockCore({
    scenario: options.scenario ?? scenarioFromSearch(window.location.search),
    storage: options.storage === undefined ? browserStorage() : options.storage,
    ...(options.validateResults ? { validateResults: true } : {}),
  });
  return () => {
    const [client, server] = createMemoryPair();
    mock.connect(server);
    return Promise.resolve(client);
  };
}

export async function mountApp(el: Element | string, options: MountOptions = {}): Promise<MountedApp> {
  const preload =
    options.preload === undefined ? ((window as { suite?: PreloadApi }).suite ?? null) : options.preload;
  const platform = preload ? createElectronPlatform(preload) : createBrowserPlatform();
  let connector = options.connector;
  if (!connector && options.transport) {
    const transport = options.transport;
    let used = false;
    // A transport can't be reopened: once it has been used, connecting again fails for good (no retries).
    connector = () =>
      used
        ? Promise.reject(
            suiteError('CORE_RESTARTED', 'The connection to the core closed and cannot be reopened.', {
              hint: 'Restart the app.',
            }),
          )
        : ((used = true), Promise.resolve(transport));
  }
  if (!connector && preload) connector = async () => messagePortTransport(await preload.connectCore());
  connector ??= await mockConnector(options);

  const pinia = createPinia();
  const shell = createShell({
    connector,
    platform,
    applets: options.applets ?? discoverApplets(),
    features: options.features ?? discoverFeatures(),
    catalogs: options.catalogs ?? discoverFeatureLocales(),
    pinia,
    ...(options.validateResults ? { validateResults: true } : {}),
    connectionId:
      options.connectionId === undefined
        ? new URLSearchParams(window.location.search).get('connectionId')
        : options.connectionId,
  });
  const app = createApp(App);
  app.use(pinia);
  app.use(shell.i18n);
  app.provide(SHELL_KEY, shell);
  await shell.start();
  app.mount(el);
  return {
    shell,
    app,
    unmount() {
      app.unmount();
      shell.dispose();
    },
  };
}
