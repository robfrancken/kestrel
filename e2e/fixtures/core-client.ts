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

type Handler = (payload: never) => void;

/**
 * A core client that survives reloads of `page`: a reload closes the window port, so the next call opens a new one.
 * Event subscriptions move to the new port; events sent while the page reloads are lost. Seed, then `reloadApp()` so
 * the UI reads what was seeded.
 */
export function reconnectingCoreClient(page: Page): CoreClient {
  let current: Promise<CoreClient> | null = null;
  const subscriptions = new Set<{ event: string; handler: Handler; off: (() => void) | null }>();

  const subscribe = (
    client: CoreClient,
    entry: { event: string; handler: Handler; off: (() => void) | null },
  ) => {
    entry.off = (client.on as (event: string, handler: Handler) => () => void)(entry.event, entry.handler);
  };
  const client = (): Promise<CoreClient> => {
    current ??= (async () => {
      await page.waitForFunction(() => (window as unknown as BridgeWindow).suite !== undefined);
      const fresh = await connectCoreClient(page);
      await fresh.ready;
      for (const entry of subscriptions) if (entry.off === null) subscribe(fresh, entry);
      return fresh;
    })();
    return current;
  };
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame() || !current) return;
    const stale = current;
    current = null;
    for (const entry of subscriptions) entry.off = null;
    void stale.then((old) => old.close()).catch(() => undefined);
  });

  const call = async (path: string[], args: unknown[]): Promise<unknown> => {
    let target: unknown = await client();
    for (const key of path) target = (target as Record<string, unknown>)[key];
    return (target as (...a: unknown[]) => Promise<unknown>)(...args);
  };
  const methods = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => (typeof key === 'string' ? methods([...path, key]) : undefined),
      apply: (_target, _this, args: unknown[]) => call(path, args),
    });

  const controls = {
    on(event: string, handler: Handler): () => void {
      const entry = { event, handler, off: null as (() => void) | null };
      subscriptions.add(entry);
      void client()
        .then((live) => {
          if (subscriptions.has(entry) && entry.off === null) subscribe(live, entry);
        })
        .catch(() => undefined);
      return () => {
        subscriptions.delete(entry);
        entry.off?.();
      };
    },
    get ready(): Promise<void> {
      return client().then(() => undefined);
    },
    close(): void {
      subscriptions.clear();
      void current?.then((live) => live.close()).catch(() => undefined);
      current = null;
    },
  };
  return new Proxy(controls, {
    get: (target, key) => {
      // Not a thenable: `await core` and returning it from an async function must not call into the core.
      if (key === 'then') return undefined;
      return key === 'on' || key === 'ready' || key === 'close' || typeof key !== 'string'
        ? (target as Record<string | symbol, unknown>)[key]
        : methods([key]);
    },
  }) as unknown as CoreClient;
}
