import { brand } from '@suite/brand';
import { isFtError } from '@suite/contracts';
import { createCoreClient, messagePortTransport } from '@suite/rpc';

import { CORE_PORT_MESSAGE } from '../shared/handshake';

// Placeholder renderer until WP 0.4's app shell: proves the typed RPC reaches the core (WP 0.2 criterion 3).

function element(testId: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
  if (!found) throw new Error(`Missing element with data-testid="${testId}".`);
  return found;
}

/** Asks the preload for a MessagePort connected to the core process. */
function connectCore(): Promise<MessagePort> {
  return new Promise((resolve) => {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown } | null;
      const [port] = event.ports;
      if (event.source === window && data?.type === CORE_PORT_MESSAGE && port) {
        window.removeEventListener('message', onMessage);
        resolve(port);
      }
    };
    window.addEventListener('message', onMessage);
    window.suiteBootstrap.requestCorePort();
  });
}

async function main(): Promise<void> {
  document.title = brand.name;
  element('app-name').textContent = brand.name;
  const status = element('core-status');
  const list = element('drivers');
  const core = createCoreClient(messagePortTransport(await connectCore()));
  try {
    const drivers = await core.drivers.list();
    status.textContent = `core: ${drivers.length} drivers`;
    for (const driver of drivers) {
      const item = document.createElement('li');
      item.dataset['testid'] = `driver-${driver.engine}`;
      item.textContent = driver.displayName;
      list.append(item);
    }
  } catch (error) {
    status.textContent = `core: error ${isFtError(error) ? error.code : 'unknown'}`;
  }
}

void main();
