import { isFtError } from '@suite/contracts';
import { createCoreClient, type CoreClient, type RpcTransport } from '@suite/rpc';
import { readonly, shallowRef, type Ref } from 'vue';

// The core client service (WP 0.4 item 2, spec 01 §5.3). Features hold one stable client; behind it the shell
// replaces the real client whenever the transport drops or the core restarts, re-subscribes events, and calls made
// while reconnecting wait instead of failing. Calls in flight when the transport dropped fail with CORE_RESTARTED.

/** Opens a fresh transport to the core: the window port under Electron, an in-memory pair in mock mode. */
export type CoreConnector = () => Promise<RpcTransport>;

export type CoreStatus = 'connecting' | 'ready' | 'reconnecting' | 'mismatch';

export interface CoreConnection {
  /** Stable across reconnects. */
  readonly client: CoreClient;
  readonly status: Readonly<Ref<CoreStatus>>;
  /** Connects for the first time; resolves once the handshake completes. */
  start(): Promise<void>;
  /** Drops the current transport and connects again (e.g. after `onCoreRestart`). */
  reconnect(): void;
  /** Called after every successful reconnect (not the first connect). */
  onReconnected(listener: () => void): () => void;
  close(): void;
}

interface Subscription {
  event: string;
  handler: (payload: unknown) => void;
  off: (() => void) | null;
}

type Callable = (...args: unknown[]) => unknown;

const DELAYS_MS = [100, 250, 500, 1000, 2000, 5000];

export function createCoreConnection(
  connector: CoreConnector,
  options: { windowId?: string; validateResults?: boolean } = {},
): CoreConnection {
  const status = shallowRef<CoreStatus>('connecting');
  let current: CoreClient | null = null;
  let generation = 0;
  let closed = false;
  let connecting: Promise<void> | null = null;
  let readyWaiters: (() => void)[] = [];
  const subscriptions = new Set<Subscription>();
  const reconnectListeners = new Set<() => void>();

  const whenReady = (): Promise<void> =>
    status.value === 'ready' && current
      ? Promise.resolve()
      : new Promise((resolve) => readyWaiters.push(resolve));

  const attach = (client: CoreClient): void => {
    for (const sub of subscriptions) {
      sub.off?.();
      sub.off = client.on(sub.event as never, sub.handler);
    }
  };

  async function connect(isReconnect: boolean): Promise<void> {
    const mine = ++generation;
    status.value = isReconnect ? 'reconnecting' : 'connecting';
    for (let attempt = 0; !closed && mine === generation; attempt++) {
      let transport: RpcTransport | null = null;
      try {
        transport = await connector();
        const client = createCoreClient(transport, options);
        await client.ready;
        if (closed || mine !== generation) {
          client.close();
          return;
        }
        current = client;
        transport.onClose?.(() => {
          if (current === client && !closed) reconnect();
        });
        attach(client);
        status.value = 'ready';
        for (const resolve of readyWaiters.splice(0)) resolve();
        if (isReconnect) for (const listener of reconnectListeners) listener();
        return;
      } catch (error) {
        transport?.close();
        if (isFtError(error) && error.code === 'CONTRACT_MISMATCH') {
          // A window and a core from different releases can't talk; only a restart fixes it (spec 01 §9).
          status.value = 'mismatch';
          return;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, DELAYS_MS[Math.min(attempt, DELAYS_MS.length - 1)]),
        );
      }
    }
  }

  function reconnect(): void {
    if (closed) return;
    const old = current;
    current = null;
    old?.close();
    connecting = connect(true);
  }

  const call = (path: string[]): unknown =>
    new Proxy(function stub() {}, {
      get: (_target, prop) =>
        typeof prop === 'string' && prop !== 'then' ? call([...path, prop]) : undefined,
      apply: async (_target, _this, args: unknown[]) => {
        await whenReady();
        let node: unknown = current;
        for (const key of path) node = (node as Record<string, unknown>)[key];
        return (node as Callable)(...args);
      },
    });

  const client = new Proxy({} as CoreClient, {
    get(_target, prop) {
      if (prop === 'on')
        return (event: string, handler: (payload: unknown) => void) => {
          const sub: Subscription = {
            event,
            handler,
            off: current ? current.on(event as never, handler) : null,
          };
          subscriptions.add(sub);
          return () => {
            sub.off?.();
            subscriptions.delete(sub);
          };
        };
      if (prop === 'ready') return whenReady();
      if (prop === 'close') return () => connection.close();
      if (prop === 'then' || typeof prop !== 'string') return undefined;
      return call([prop]);
    },
  });

  const connection: CoreConnection = {
    client,
    status: readonly(status),
    start: () => (connecting ??= connect(false)),
    reconnect,
    onReconnected(listener) {
      reconnectListeners.add(listener);
      return () => reconnectListeners.delete(listener);
    },
    close() {
      closed = true;
      current?.close();
      current = null;
      readyWaiters = [];
    },
  };
  return connection;
}
