import { brand } from '@suite/brand';
import {
  contractMajor,
  suiteError,
  SuiteErrorException,
  type EventCatalog,
  type SuiteError,
  type MethodCatalog,
  type ParamsOf,
  type PayloadOf,
  type ResultOf,
} from '@suite/contracts';

import { parseRpcMessage, type RpcMessage } from './protocol';
import type { RpcTransport } from './transport';

export interface CallOptions {
  /** Aborting sends `{ t: 'cancel' }` and rejects the call with CANCELLED (spec 02 §4.3). */
  signal?: AbortSignal;
}

type MethodFunction<C extends MethodCatalog, K extends keyof C> =
  undefined extends ParamsOf<C, K>
    ? (params?: ParamsOf<C, K>, options?: CallOptions) => Promise<ResultOf<C, K>>
    : (params: ParamsOf<C, K>, options?: CallOptions) => Promise<ResultOf<C, K>>;

/** `core.connections.external.detect(…)`: one nested object per dot in the method names. */
export type MethodTree<C extends MethodCatalog, Prefix extends string = ''> = {
  [
    K in keyof C & string as K extends `${Prefix}${infer Head}.${string}`
      ? Head
      : K extends `${Prefix}${infer Leaf}`
        ? Leaf
        : never
  ]: K extends `${Prefix}${infer Head}.${string}` ? MethodTree<C, `${Prefix}${Head}.`> : MethodFunction<C, K>;
};

export interface RpcClientControls<E extends EventCatalog> {
  /** Subscribes to an event; returns the unsubscribe function (spec 02 §4.4). */
  on: <K extends keyof E & string>(event: K, handler: (payload: PayloadOf<E, K>) => void) => () => void;
  /** Resolves once the server's hello arrives; rejects with CONTRACT_MISMATCH if its major version differs. */
  readonly ready: Promise<void>;
  /**
   * Rejects every pending call with CORE_RESTARTED and closes the transport. The same happens when the transport
   * reports that the other side closed. A closed client stays closed: after a core restart, create a new one.
   */
  close: () => void;
}

export type RpcClient<C extends MethodCatalog, E extends EventCatalog> = MethodTree<C> & RpcClientControls<E>;

export interface RpcClientOptions<C extends MethodCatalog, E extends EventCatalog> {
  transport: RpcTransport;
  methods: C;
  events: E;
  contractVersion: string;
  windowId?: string;
  /** Validate every result against the catalog (spec 02 §4.5: tests only). */
  validateResults?: boolean;
}

const RESERVED = new Set(['on', 'ready', 'close', 'then']);

interface Pending {
  method: string;
  resolve: (result: unknown) => void;
  reject: (error: SuiteErrorException) => void;
  cleanup: () => void;
}

/** A typed RPC client (spec 02 §4). Requests made before the handshake completes are queued. */
export function createRpcClient<C extends MethodCatalog, E extends EventCatalog>(
  options: RpcClientOptions<C, E>,
): RpcClient<C, E> {
  const { transport, methods, contractVersion } = options;
  for (const name of Object.keys(methods)) {
    const namespace = name.split('.')[0] ?? name;
    if (RESERVED.has(namespace))
      throw suiteError('INTERNAL', `RPC namespace "${namespace}" collides with a client control`);
  }

  let nextId = 1;
  let state: 'connecting' | 'ready' | 'mismatch' | 'closed' = 'connecting';
  let mismatch: SuiteError | null = null;
  const queue: Extract<RpcMessage, { t: 'req' }>[] = [];
  const pending = new Map<number, Pending>();
  // Each entry is its own object (not the handler function) so that registering the same function twice for the
  // same event creates two distinct subscriptions: two deliveries, and each unsubscribe removes only its own.
  const listeners = new Map<string, Set<{ handler: (payload: unknown) => void }>>();

  let settleReady!: { resolve: () => void; reject: (error: SuiteErrorException) => void };
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = { resolve, reject };
  });
  // Callers that never await `ready` must not see an unhandled rejection.
  ready.catch(() => undefined);

  const failAll = (error: SuiteError): void => {
    for (const [id, entry] of pending) {
      pending.delete(id);
      entry.cleanup();
      entry.reject(new SuiteErrorException(error));
    }
    queue.length = 0;
  };

  // transport.send throws synchronously for a non-cloneable payload (DataCloneError). That must not surface as a
  // raw platform error, and must not leave the pending entry (and its abort listener) orphaned (spec 04 §7).
  const sendFailed = (method: string): SuiteErrorException =>
    suiteError('INVALID_INPUT', `The params for "${method}" could not be sent over the port.`);

  const onMessage = (raw: unknown): void => {
    const message = parseRpcMessage(raw);
    if (!message) return;
    switch (message.t) {
      case 'hello': {
        if (message.role !== 'server' || state !== 'connecting') return;
        const major = contractMajor(message.contractVersion);
        if (major === null || major !== contractMajor(contractVersion)) {
          state = 'mismatch';
          mismatch = {
            code: 'CONTRACT_MISMATCH',
            message: `The core speaks contract ${message.contractVersion}; this window speaks ${contractVersion}.`,
            hint: `Restart ${brand.name}.`,
            retryable: false,
          };
          failAll(mismatch);
          settleReady.reject(new SuiteErrorException(mismatch));
          return;
        }
        state = 'ready';
        for (const request of queue.splice(0)) {
          try {
            transport.send(request);
          } catch {
            const entry = pending.get(request.id);
            if (entry) {
              pending.delete(request.id);
              entry.cleanup();
              entry.reject(sendFailed(entry.method));
            }
          }
        }
        settleReady.resolve();
        return;
      }
      case 'res': {
        const entry = pending.get(message.id);
        if (!entry) return; // cancelled, or not ours
        pending.delete(message.id);
        entry.cleanup();
        if (!message.ok) {
          entry.reject(new SuiteErrorException(message.error));
          return;
        }
        const result = message.result ?? null;
        const spec = Object.hasOwn(methods, entry.method) ? methods[entry.method] : undefined;
        if (options.validateResults && spec) {
          const parsed = spec.result.safeParse(result);
          if (!parsed.success) {
            const detail = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
            entry.reject(suiteError('INTERNAL', `Invalid result from ${entry.method}`, { detail }));
            return;
          }
        }
        entry.resolve(result);
        return;
      }
      case 'evt':
        for (const entry of [...(listeners.get(message.event) ?? [])]) {
          try {
            entry.handler(message.payload);
          } catch {
            // One failing subscriber must not stop the others.
          }
        }
        return;
      default:
        return;
    }
  };

  const restarted: SuiteError = {
    code: 'CORE_RESTARTED',
    message: 'The connection to the core was closed',
    retryable: true,
  };

  const shutDown = (): void => {
    if (state === 'closed') return;
    state = 'closed';
    failAll(restarted);
    settleReady.reject(new SuiteErrorException(restarted));
    unsubscribe();
    offClose?.();
  };

  const unsubscribe = transport.onMessage(onMessage);
  // The core went away (crash or restart): pending calls end with CORE_RESTARTED (spec 01 §7).
  const offClose = transport.onClose?.(shutDown);
  try {
    transport.send(
      options.windowId === undefined
        ? { t: 'hello', contractVersion, role: 'client' }
        : { t: 'hello', contractVersion, role: 'client', windowId: options.windowId },
    );
  } catch {
    // The transport is already broken; there is no handshake to wait for. Settle like the close path instead of
    // leaving `ready` and every future call stuck forever, and don't let the throw escape the constructor as a
    // non-SuiteError (spec 04 §7).
    shutDown();
  }

  function call(method: string, params: unknown, callOptions: CallOptions = {}): Promise<unknown> {
    if (state === 'mismatch' && mismatch) return Promise.reject(new SuiteErrorException(mismatch));
    if (state === 'closed') return Promise.reject(new SuiteErrorException(restarted));
    const { signal } = callOptions;
    if (signal?.aborted) return Promise.reject(suiteError('CANCELLED', 'Cancelled'));
    const id = nextId++;
    const request: Extract<RpcMessage, { t: 'req' }> = { t: 'req', id, method, params };
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        if (!pending.delete(id)) return;
        const queued = queue.indexOf(request);
        if (queued >= 0) {
          queue.splice(queued, 1);
        } else {
          // Whether the cancel notice reaches the server doesn't change the local answer: the caller asked to
          // cancel, so this rejects with CANCELLED regardless. There is nowhere useful to report a throw here; the
          // server cleans up once it notices the port closed (spec 04 §7).
          try {
            transport.send({ t: 'cancel', id });
          } catch {
            // Swallowed; see above.
          }
        }
        reject(suiteError('CANCELLED', 'Cancelled'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = (): void => signal?.removeEventListener('abort', onAbort);
      pending.set(id, { method, resolve, reject, cleanup });
      if (state === 'ready') {
        try {
          transport.send(request);
        } catch {
          pending.delete(id);
          cleanup();
          reject(sendFailed(method));
        }
      } else {
        queue.push(request);
      }
    });
  }

  const controls: RpcClientControls<E> = {
    on(event, handler) {
      const set = listeners.get(event) ?? new Set();
      listeners.set(event, set);
      const entry = { handler: handler as (payload: unknown) => void };
      set.add(entry);
      return () => set.delete(entry);
    },
    ready,
    close() {
      if (state === 'closed') return;
      shutDown();
      try {
        transport.close();
      } catch {
        // The port may already be destroyed (e.g. a destroyed Electron MessagePortMain); nothing to report to
        // (spec 04 §7), and `shutDown()` already settled every pending and queued call.
      }
    },
  };

  const node = (path: string[]): unknown =>
    new Proxy(() => undefined, {
      get: (_target, key) => (typeof key === 'string' && key !== 'then' ? node([...path, key]) : undefined),
      apply: (_target, _this, args: unknown[]) =>
        call(path.join('.'), args[0], args[1] as CallOptions | undefined),
    });

  return new Proxy(controls, {
    get: (target, key, receiver) => {
      if (typeof key !== 'string' || key === 'then') return undefined;
      // Object.hasOwn, not `in`: `controls` is a plain object, so `'toString' in controls` is true via
      // Object.prototype even though `controls` has no such property of its own. Using `in` would resolve
      // `client.toString`/`client.valueOf`/`client.__proto__` to Object.prototype members instead of dispatching
      // them as RPC calls — the RESERVED check above only guards the names `controls` actually owns (on, ready,
      // close) plus `then`, which is handled above.
      if (Object.hasOwn(target, key)) return Reflect.get(target, key, receiver) as unknown;
      return node([key]);
    },
  }) as RpcClient<C, E>;
}
