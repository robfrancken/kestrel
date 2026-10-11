import type { Page } from '@playwright/test';
import type { PreloadApi } from '@suite/contracts';
import { createCoreClient, type CoreClient, type RpcMessage, type RpcTransport } from '@suite/rpc';

// A typed core client in the test process (WP 2.9 item 1). The renderer opens a window port with the preload's
// `connectCore()` (test builds and production alike); this module relays its messages to and from Node, so seeding
// and assertions use `@suite/rpc`'s real client with result validation, exactly as the renderer does.

const BINDING = '__suiteE2eCoreMessage';

interface BridgeWindow {
  suite?: PreloadApi;
  __suiteE2ePorts?: Map<string, MessagePort>;
  [BINDING]?: (bridgeId: string, message: unknown) => Promise<void>;
}

type Listener = (message: unknown) => void;

const pageListeners = new WeakMap<Page, Map<string, Set<Listener>>>();
let nextBridge = 0;

async function listenersFor(page: Page): Promise<Map<string, Set<Listener>>> {
  let listeners = pageListeners.get(page);
  if (!listeners) {
    const created = new Map<string, Set<Listener>>();
    listeners = created;
    pageListeners.set(page, created);
    await page.exposeFunction(BINDING, (bridgeId: string, message: unknown) => {
      for (const listener of created.get(bridgeId) ?? []) listener(message);
    });
  }
  return listeners;
}

/** Opens a window port in `page` and returns a typed core client over it. Close it when done. */
export async function connectCoreClient(page: Page): Promise<CoreClient> {
  const bridgeId = `bridge-${process.pid}-${nextBridge++}`;
  const listeners = await listenersFor(page);
  const own = new Set<Listener>();
  listeners.set(bridgeId, own);

  const windowId = await page.evaluate(async (id) => {
    const win = window as unknown as BridgeWindow;
    if (!win.suite) throw new Error('window.suite is missing: is this the desktop app?');
    const port = await win.suite.connectCore();
    win.__suiteE2ePorts ??= new Map();
    win.__suiteE2ePorts.set(id, port);
    port.onmessage = (event: MessageEvent) => void win.__suiteE2eCoreMessage?.(id, event.data);
    return win.suite.windowId;
  }, bridgeId);

  // page.evaluate calls may overlap; chaining them keeps the messages in order, as a port would.
  let outbox: Promise<void> = Promise.resolve();
  let closed = false;
  const transport: RpcTransport = {
    send(message: RpcMessage) {
      outbox = outbox
        .then(() =>
          page.evaluate(
            ([id, payload]) =>
              (window as unknown as BridgeWindow).__suiteE2ePorts?.get(id)?.postMessage(payload),
            [bridgeId, message] as const,
          ),
        )
        .catch(() => undefined);
    },
    onMessage(listener) {
      own.add(listener);
      return () => own.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      listeners.delete(bridgeId);
      outbox = outbox
        .then(() =>
          page.evaluate((id) => {
            const ports = (window as unknown as BridgeWindow).__suiteE2ePorts;
            ports?.get(id)?.close();
            ports?.delete(id);
          }, bridgeId),
        )
        .catch(() => undefined);
    },
  };
  return createCoreClient(transport, { windowId, validateResults: true });
}
