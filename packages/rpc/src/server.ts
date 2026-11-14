import { brand } from '@suite/brand';
import {
  contractMajor,
  suiteError,
  toSuiteError,
  toPlainSuiteError,
  type EventCatalog,
  type EventRouting,
  type SuiteError,
  type MethodCatalog,
  type ParsedParamsOf,
  type PayloadOf,
  type ResultOf,
} from '@suite/contracts';

import { parseRpcMessage, type RpcMessage } from './protocol';
import type { RpcTransport } from './transport';

/** One connected client: a window's port in the core, or the core's parent port in the main process. */
export interface OriginPort {
  /** A unique id for this connection, stable while it lives. */
  readonly id: string;
  /** The `windowId` from the client's hello; null until the hello arrives or when the client sent none. */
  readonly windowId: string | null;
}

/** The names of the events in `E` with the given routing (spec 02 §4.4). */
export type EventsRouted<E extends EventCatalog, R extends EventRouting> = {
  [K in keyof E & string]: E[K]['routing'] extends R ? K : never;
}[keyof E & string];

export interface HandlerContext<E extends EventCatalog> {
  /** Aborted when the client cancels the request or disconnects (spec 02 §4.3). */
  signal: AbortSignal;
  /** The connection that sent the request; keep it to send origin-routed events later (`toOrigin`). */
  origin: OriginPort;
  /** Sends an origin-routed event to the requesting window. */
  emit: <K extends EventsRouted<E, 'origin'>>(event: K, payload: PayloadOf<E, K>) => void;
}

export type Handler<C extends MethodCatalog, E extends EventCatalog, K extends keyof C> = (
  params: ParsedParamsOf<C, K>,
  context: HandlerContext<E>,
) => ResultOf<C, K> | Promise<ResultOf<C, K>>;

export type Handlers<C extends MethodCatalog, E extends EventCatalog> = { [K in keyof C]?: Handler<C, E, K> };

export interface RpcServerOptions<C extends MethodCatalog, E extends EventCatalog> {
  methods: C;
  events: E;
  contractVersion: string;
  handlers: Handlers<C, E>;
  /** Maps a thrown value to the error sent to the client. Default: `toSuiteError`, which hides unknown errors' text. */
  toError?: (error: unknown) => SuiteError;
  /** Validate every result against the catalog before sending it (spec 02 §4.5: tests only). */
  validateResults?: boolean;
  /**
   * Asked for every request before anything else, the hello and the catalog included; `false` disconnects the client
   * without a reply. The MCP bridge (WP 5.18) closes a call before its proof this way.
   */
  admit?: (origin: OriginPort, method: string) => boolean;
}

export interface RpcServer<E extends EventCatalog> {
  /** Starts serving a client over `transport`. */
  connect: (transport: RpcTransport) => OriginPort;
  /** Aborts the connection's in-flight handlers and closes its transport. */
  disconnect: (origin: OriginPort) => void;
  /** Sends a broadcast event to every connected client that has completed the handshake. */
  broadcast: <K extends EventsRouted<E, 'broadcast'>>(event: K, payload: PayloadOf<E, K>) => void;
  /** Sends an origin-routed event to one client. Does nothing if it has disconnected. */
  toOrigin: <K extends EventsRouted<E, 'origin'>>(
    origin: OriginPort,
    event: K,
    payload: PayloadOf<E, K>,
  ) => void;
  /** The connected clients. */
  connections: () => OriginPort[];
  /** Disconnects every client. */
  close: () => void;
}

interface Connection {
  origin: { id: string; windowId: string | null };
  transport: RpcTransport;
  handshake: 'waiting' | 'ok' | 'mismatch';
  clientVersion: string | null;
  inFlight: Map<number, AbortController>;
  dispose: () => void;
}

/** The RPC server (spec 02 §4): validates params, runs handlers, routes events. */
export function createRpcServer<C extends MethodCatalog, E extends EventCatalog>(
  options: RpcServerOptions<C, E>,
): RpcServer<E> {
  const { methods, events, contractVersion, handlers } = options;
  const toError = options.toError ?? ((error: unknown) => toSuiteError(error));
  const connections = new Map<string, Connection>();
  let nextConnection = 1;

  const send = (connection: Connection, message: RpcMessage): void => {
    if (!connections.has(connection.origin.id)) return;
    try {
      connection.transport.send(message);
    } catch {
      // The port is dead or hostile; there is nowhere to report to (spec 04 §7). The connection's own onClose, or
      // the client's close handling once it notices, is what rejects pending calls with CORE_RESTARTED.
    }
  };

  // Routing is checked at run time too: a broadcast event sent to one window, or the reverse, is a bug.
  const checkRouting = (event: string, routing: EventRouting): void => {
    const spec = Object.hasOwn(events, event) ? events[event] : undefined;
    if (!spec) throw suiteError('INTERNAL', `Unknown event "${event}"`);
    if (spec.routing !== routing)
      throw suiteError('INTERNAL', `Event "${event}" is ${spec.routing}-routed, not ${routing}`);
  };

  const sendEvent = (connection: Connection, event: string, payload: unknown): void => {
    if (connection.handshake === 'ok') send(connection, { t: 'evt', event, payload });
  };

  const respondError = (connection: Connection, id: number, error: SuiteError): void => {
    send(connection, { t: 'res', id, ok: false, error: toPlainSuiteError(error) });
  };

  async function handleRequest(
    connection: Connection,
    request: Extract<RpcMessage, { t: 'req' }>,
  ): Promise<void> {
    const { id, method } = request;
    if (options.admit && !options.admit(connection.origin, method)) {
      server.disconnect(connection.origin);
      return;
    }
    if (connection.handshake !== 'ok') {
      // A client must say hello first (spec 02 §4.2); a mismatched one gets CONTRACT_MISMATCH for every request.
      respondError(connection, id, {
        code: 'CONTRACT_MISMATCH',
        message:
          connection.clientVersion === null
            ? 'The client sent a request before its hello.'
            : `This window speaks contract ${connection.clientVersion}; the core speaks ${contractVersion}.`,
        hint: `Restart ${brand.name}.`,
        retryable: false,
      });
      return;
    }
    const spec = Object.hasOwn(methods, method) ? methods[method] : undefined;
    const handler = Object.hasOwn(handlers, method) ? handlers[method] : undefined;
    if (!spec || !handler) {
      respondError(connection, id, suiteError('UNSUPPORTED', `Method ${method} is not supported`));
      return;
    }
    const parsed = spec.params.safeParse(request.params);
    if (!parsed.success) {
      respondError(
        connection,
        id,
        suiteError('INVALID_INPUT', `Invalid params for ${method}`, {
          detail: parsed.error.issues
            .map((issue) => `${issue.path.join('.') || '(root)'}: ${issue.message}`)
            .join('; '),
          data: {
            issues: parsed.error.issues.map(({ path, message }) => ({ path: path.map(String), message })),
          },
        }),
      );
      return;
    }
    const controller = new AbortController();
    connection.inFlight.set(id, controller);
    const context: HandlerContext<E> = {
      signal: controller.signal,
      origin: connection.origin,
      emit: (event, payload) => {
        checkRouting(event, 'origin');
        sendEvent(connection, event, payload);
      },
    };
    try {
      const value: unknown = await (handler as Handler<MethodCatalog, E, string>)(parsed.data, context);
      const result = value === undefined ? null : value;
      if (options.validateResults) {
        const checked = spec.result.safeParse(result);
        if (!checked.success) {
          const detail = checked.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
          respondError(connection, id, suiteError('INTERNAL', `Invalid result from ${method}`, { detail }));
          return;
        }
      }
      send(connection, { t: 'res', id, ok: true, result });
    } catch (error) {
      respondError(
        connection,
        id,
        controller.signal.aborted ? suiteError('CANCELLED', 'Cancelled') : toError(error),
      );
    } finally {
      connection.inFlight.delete(id);
    }
  }

  const onMessage = (connection: Connection, raw: unknown): void => {
    const message = parseRpcMessage(raw);
    if (!message) return;
    switch (message.t) {
      case 'hello':
        if (message.role !== 'client' || connection.handshake !== 'waiting') return;
        connection.clientVersion = message.contractVersion;
        connection.origin.windowId = message.windowId ?? null;
        {
          const major = contractMajor(message.contractVersion);
          connection.handshake =
            major !== null && major === contractMajor(contractVersion) ? 'ok' : 'mismatch';
        }
        send(connection, { t: 'hello', contractVersion, role: 'server' });
        return;
      case 'req':
        // handleRequest only rejects if respondError's send rethrows; send now swallows, but a future throw here
        // must not become an unhandled rejection that could take down the host process (spec 01 §9).
        void handleRequest(connection, message).catch(() => undefined);
        return;
      case 'cancel':
        connection.inFlight.get(message.id)?.abort();
        return;
      default:
        return;
    }
  };

  const server: RpcServer<E> = {
    connect(transport) {
      const origin = { id: `c${nextConnection++}`, windowId: null };
      const connection: Connection = {
        origin,
        transport,
        handshake: 'waiting',
        clientVersion: null,
        inFlight: new Map(),
        dispose: () => undefined,
      };
      const offMessage = transport.onMessage((raw) => onMessage(connection, raw));
      const offClose = transport.onClose?.(() => server.disconnect(origin));
      connection.dispose = () => {
        offMessage();
        offClose?.();
      };
      connections.set(origin.id, connection);
      return origin;
    },
    disconnect(origin) {
      const connection = connections.get(origin.id);
      if (!connection) return;
      connections.delete(origin.id);
      for (const controller of connection.inFlight.values()) controller.abort();
      connection.inFlight.clear();
      connection.dispose();
      try {
        connection.transport.close();
      } catch {
        // The port may already be destroyed; there is nowhere useful to report it (spec 04 §7). `close()` calls
        // this in a loop over every connection, and one throwing port must not stop the rest from being
        // disconnected.
      }
    },
    broadcast(event, payload) {
      checkRouting(event, 'broadcast');
      for (const connection of connections.values()) sendEvent(connection, event, payload);
    },
    toOrigin(origin, event, payload) {
      checkRouting(event, 'origin');
      const connection = connections.get(origin.id);
      if (connection) sendEvent(connection, event, payload);
    },
    connections: () => [...connections.values()].map((connection) => connection.origin),
    close() {
      for (const connection of [...connections.values()]) server.disconnect(connection.origin);
    },
  };
  return server;
}
