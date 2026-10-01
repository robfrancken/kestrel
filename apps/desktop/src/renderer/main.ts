import { CORE_PORT_MESSAGE, isPong, type Ping } from '../shared/handshake';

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
    window.freeTableBootstrap.requestCorePort();
  });
}

async function main(): Promise<void> {
  const coreStatus = element('core-status');
  const sqliteStatus = element('sqlite-status');
  const port = await connectCore();
  port.onmessage = (event: MessageEvent<unknown>) => {
    if (isPong(event.data)) {
      coreStatus.textContent = `core: pong from ${event.data.core}`;
      sqliteStatus.textContent = `sqlite: ${event.data.sqlite}`;
    }
  };
  const ping: Ping = { type: 'ping' };
  port.postMessage(ping);
}

void main();
