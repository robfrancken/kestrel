import './styles.css';

import { mountApp, type MountedApp } from '@suite/app';
import { brand, withBrand } from '@suite/brand';
import { isSuiteError } from '@suite/contracts';
import { createCoreClient, messagePortTransport } from '@suite/rpc';

import en from './locales/en.json';

// The desktop renderer entry (spec 01 §2.3): the app shell from @suite/app, connected to the core through
// `window.suite.connectCore()`.

let mounted: MountedApp | null = null;
let mountError: string | null = null;

function installTestHooks(): void {
  const suite = window.suite;
  const hooks = window.suiteTestHooks;
  if (!suite?.isTestBuild || !hooks) return;
  /** `call` on a core client over a fresh window port, closed after. */
  const withCore = async <T>(
    call: (client: ReturnType<typeof createCoreClient>) => Promise<T>,
  ): Promise<T> => {
    const client = createCoreClient(messagePortTransport(await suite.connectCore()), {
      windowId: suite.windowId,
    });
    try {
      return await call(client);
    } finally {
      client.close();
    }
  };
  const testHooks: RendererTestHooks = {
    coreStatus: () => mounted?.shell.core.status.value ?? null,
    mountError: () => mountError,
    drivers: () => withCore(async (client) => (await client.drivers.list()).map((driver) => driver.engine)),
    testConnection: (draft) => withCore((client) => client.connections.test({ draft })),
    crashCore: () => hooks.crashCore(),
    metrics: () => hooks.metrics(),
  };
  Object.defineProperty(window, 'suiteTest', { value: Object.freeze(testHooks) });
}

/** Without a shell there is nothing else on screen: say so plainly rather than show a blank window. */
function showStartFailure(error: unknown): void {
  const root = document.querySelector('#app') ?? document.body;
  const box = document.createElement('div');
  box.dataset['testid'] = 'app.startFailed';
  box.style.cssText = 'padding:32px;font:14px/1.5 system-ui,sans-serif';
  const message = document.createElement('p');
  message.textContent = withBrand(en.startFailed);
  const detail = document.createElement('pre');
  detail.textContent = isSuiteError(error) ? `${error.code}: ${error.message}` : String(error);
  box.append(message, detail);
  root.replaceChildren(box);
}

async function main(): Promise<void> {
  document.title = brand.name;
  installTestHooks();
  try {
    mounted = await mountApp('#app');
  } catch (error) {
    mountError = isSuiteError(error) ? error.code : 'INTERNAL';
    showStartFailure(error);
  }
}

void main();
