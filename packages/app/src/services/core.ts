import { SuiteErrorException, isSuiteError, toPlainSuiteError, type SuiteError } from '@suite/contracts';
import { createCoreClient, type CoreClient, type RpcTransport } from '@suite/rpc';
import { readonly, shallowRef, type Ref } from 'vue';

// The core client service (WP 0.4 item 2, spec 01 §5.3). Features hold one stable client; behind it the shell
// replaces the real client whenever the transport drops or the core restarts, re-subscribes events, and calls made
// while reconnecting wait instead of failing. Calls in flight when the transport dropped fail with CORE_RESTARTED.
// Once the connection can't come back (closed, a version mismatch, or a connector that fails for good), waiting and
// later calls reject with that reason instead of hanging.
// A call on a connection the core doesn't have open (an app restart, a core restart) asks the `reopen` hook to open
// it again, then retries once (spec 01 §9: connections reopen when next used). Nothing ran on the failed call, so the
// retry can't run a statement twice.

/** Opens a fresh transport to the core: the window port under Electron, an in-memory pair in mock mode. */
export type CoreConnector = () => Promise<RpcTransport>;

/** `mismatch` and `failed` are final: only restarting the app recovers. */
export type CoreStatus = 'connecting' | 'ready' | 'reconnecting' | 'mismatch' | 'failed';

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

/** The connection a "not open" error names (spec 01 §9), or null for any other error. */
export function notOpenConnection(error: unknown): string | null {
  if (!isSuiteError(error) || error.code !== 'NOT_FOUND' || error.data?.reason !== 'notOpen') return null;
  const id = error.data.connectionId;
  return typeof id === 'string' ? id : null;
}

export interface CoreConnectionOptions {
  windowId?: string;
  validateResults?: boolean;
  /**
   * Opens a connection the core no longer has. Resolves true to retry the failed call, false to fail it as it
   * failed; a rejection fails it with that error. Calls that fail together share one reopen.
   */
  reopen?: (connectionId: string) => Promise<boolean>;
}

export function createCoreConnection(
  connector: CoreConnector,
  options: CoreConnectionOptions = {},
): CoreConnection {
  const status = shallowRef<CoreStatus>('connecting');
  let current: CoreClient | null = null;
  let generation = 0;
  let closed = false;
  let connecting: Promise<void> | null = null;
  /** Why the connection can't come back; set once, by close(), a mismatch, or a connector's final failure. */
  let final: SuiteError | null = null;
  const readyWaiters: { resolve: () => void; reject: (error: SuiteErrorException) => void }[] = [];
  const subscriptions = new Set<Subscription>();
  const reconnectListeners = new Set<() => void>();
  const reopening = new Map<string, Promise<boolean>>();

  const reopen = (connectionId: string): Promise<boolean> => {
    const hook = options.reopen;
    if (!hook) return Promise.resolve(false);
    let pending = reopening.get(connectionId);
    if (!pending) {
      pending = hook(connectionId).finally(() => reopening.delete(connectionId));
      reopening.set(connectionId, pending);
    }
    return pending;
  };

  const whenReady = (): Promise<void> => {
    if (final) return Promise.reject(new SuiteErrorException(final));
    if (status.value === 'ready' && current) return Promise.resolve();
    return new Promise((resolve, reject) => readyWaiters.push({ resolve, reject }));
  };

  /** Ends the connection for good: waiting calls and every later call reject with `reason`. */
  const fail = (reason: SuiteError, finalStatus: CoreStatus): void => {
    final ??= toPlainSuiteError(reason);
    status.value = finalStatus;
    for (const waiter of readyWaiters.splice(0)) waiter.reject(new SuiteErrorException(final));
  };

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
        for (const waiter of readyWaiters.splice(0)) waiter.resolve();
        if (isReconnect) for (const listener of reconnectListeners) listener();
        return;
      } catch (error) {
        transport?.close();
        if (isSuiteError(error) && error.code === 'CONTRACT_MISMATCH') {
          // A window and a core from different releases can't talk; only a restart fixes it (spec 01 §9).
          fail(error, 'mismatch');
          return;
        }
        if (isSuiteError(error) && !error.retryable) {
          // The connector says retrying can't help (a single-use transport that has closed).
          fail(error, 'failed');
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
        const invoke = async (): Promise<unknown> => {
          // The client can be replaced between "ready" and this continuation (a reconnect): wait again.
          let target: CoreClient | null = null;
          while (!target) {
            await whenReady();
            target = current;
          }
          let node: unknown = target;
          for (const key of path) node = (node as Record<string, unknown>)[key];
          return (node as Callable)(...args);
        };
        try {
          return await invoke();
        } catch (error) {
          const connectionId = notOpenConnection(error);
          if (connectionId === null || !(await reopen(connectionId))) throw error;
          return invoke();
        }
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
      fail(
        {
          code: 'CORE_RESTARTED',
          message: 'This window closed its connection to the core.',
          retryable: false,
        },
        status.value === 'mismatch' ? 'mismatch' : 'failed',
      );
    },
  };
  return connection;
}
