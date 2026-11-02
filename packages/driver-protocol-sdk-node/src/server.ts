import { suiteError } from '@suite/contracts';
import {
  HOST_NOTIFICATIONS,
  JSON_RPC_CODES,
  JsonRpcNotificationSchema,
  JsonRpcRequestSchema,
  MAX_MESSAGE_BYTES,
  negotiateProtocol,
  PROTOCOL_METHODS,
  toJsonRpcError,
  type ProtocolMethod,
  type ProtocolTransport,
} from '@suite/driver-api/protocol';

import { catalogHandlers, dialectHandlers } from './catalog';
import {
  ProtocolError,
  type Call,
  type Handler,
  type ParamsOf,
  type ResultOf,
  type ServedEngine,
  type ServerContext,
} from './context';
import { BATCH_BYTES, cancel, ENVELOPE_BYTES, execute, failExecutions, grantCredit } from './execute';
import { closeSession, sessionHandlers } from './sessions';

// The transport-independent server of external driver protocol 1.0 (WP 5.1 §3.9, docs/protocols/external-driver.md).
// It parses every message from the host with the protocol's schemas before it uses anything in it, answers each
// request on its own (an execute runs while a cancel arrives), maps every thrown error with `toJsonRpcError`, and never
// lets a handler's failure escape: a bad message gets an error or is ignored, never a crash.

/** The protocol version this SDK speaks. */
const SPOKEN = '1.0';
/** How long stopping waits for the sessions to close, so a driver exits within 2 s of its stdin ending (§2.1). */
const STOP_WAIT_MS = 1000;

export interface ServeOptions {
  driver: { name: string; version: string };
}

type Rest = Exclude<ProtocolMethod, 'initialize' | 'shutdown'>;

const HANDLERS: { [M in Rest]: Handler<M> } = {
  ...sessionHandlers,
  'session.execute': execute,
  'session.cancel': cancel,
  ...catalogHandlers,
  ...dialectHandlers,
};

const isMethod = (name: string): name is ProtocolMethod => Object.hasOwn(PROTOCOL_METHODS, name);
const isHostNotification = (name: string): name is keyof typeof HOST_NOTIFICATIONS =>
  Object.hasOwn(HOST_NOTIFICATIONS, name);

/**
 * Serves `engines` over `transport` until the host sends `exit` or its side ends; `closed` resolves then, after the
 * sessions are closed (or a second, whichever comes first) and the transport is closed.
 */
export function serveDriver(
  engines: ServedEngine[],
  transport: ProtocolTransport,
  opts: ServeOptions,
): { closed: Promise<void> } {
  const stop = new AbortController();
  let sessionCount = 0;
  const ctx: ServerContext = {
    engines: new Map(engines.map((engine) => [engine.descriptor.info.engine, engine])),
    sessions: new Map(),
    executions: new Map(),
    notify: (method, params) => transport.send({ jsonrpc: '2.0', method, params }),
    limits: { batchBytes: BATCH_BYTES, messageBytes: MAX_MESSAGE_BYTES },
    stopping: stop.signal,
    nextSessionId: () => `s${++sessionCount}`,
  };
  /** `new` until `initialize` succeeds, `initializing` until `initialized`, then `ready`; `shutdown` ends it. */
  let phase: 'new' | 'initializing' | 'ready' | 'shutdown' = 'new';
  let resolveClosed!: () => void;
  const closed = new Promise<void>((resolve) => (resolveClosed = resolve));

  const closeAll = async (reason: string): Promise<void> => {
    failExecutions(ctx, null, suiteError('CANCELLED', reason), true);
    await Promise.all([...ctx.sessions.values()].map((open) => closeSession(ctx, open, reason)));
  };

  let stopping = false;
  const stopServer = (): void => {
    if (stopping) return;
    stopping = true;
    stop.abort();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((resolve) => (timer = setTimeout(resolve, STOP_WAIT_MS)));
    void Promise.race([closeAll('The driver is stopping'), waited]).then(() => {
      clearTimeout(timer);
      transport.close();
      resolveClosed();
    });
  };

  const initialize = (params: ParamsOf<'initialize'>): ResultOf<'initialize'> => {
    if (phase !== 'new') throw suiteError('INVALID_INPUT', 'The driver is already initialized');
    if (negotiateProtocol(params.protocol, SPOKEN) === null)
      throw new ProtocolError(
        JSON_RPC_CODES.invalidParams,
        `This driver speaks protocol ${SPOKEN}, which a host speaking ${params.protocol} can't use`,
      );
    // Never a line longer than the host reads.
    const max = Math.min(params.maxMessageBytes, MAX_MESSAGE_BYTES);
    ctx.limits = { messageBytes: max, batchBytes: Math.max(1, Math.min(BATCH_BYTES, max - ENVELOPE_BYTES)) };
    phase = 'initializing';
    return {
      protocol: SPOKEN,
      driver: { name: opts.driver.name, version: opts.driver.version },
      engines: engines.map((engine) => ({
        id: engine.descriptor.info.engine,
        bulkTables: engine.bulkTables === true,
      })),
    };
  };

  const run = async (method: ProtocolMethod, raw: unknown, call: Call): Promise<unknown> => {
    if (method !== 'initialize' && phase !== 'ready')
      throw suiteError(
        'INVALID_INPUT',
        phase === 'shutdown' ? 'The driver is shutting down' : "The driver isn't initialized",
      );
    const parsed = PROTOCOL_METHODS[method].params.safeParse(raw);
    if (!parsed.success) {
      const where = parsed.error.issues[0]?.path.join('.') ?? '';
      throw new ProtocolError(JSON_RPC_CODES.invalidParams, `Invalid params for ${method} ${where}`.trim());
    }
    if (method === 'initialize') return initialize(parsed.data as ParamsOf<'initialize'>);
    if (method === 'shutdown') {
      phase = 'shutdown';
      await closeAll('The driver is shutting down');
      return {};
    }
    const handler = HANDLERS[method] as Handler<Rest>;
    return handler(ctx, parsed.data as ParamsOf<Rest>, call);
  };

  /** Answers one request. A result that can't be encoded (a BigInt, a cycle) is answered as an internal error. */
  const answer = async (id: number | string, method: string, raw: unknown): Promise<void> => {
    try {
      if (!isMethod(method))
        throw new ProtocolError(JSON_RPC_CODES.methodNotFound, 'This driver has no such method');
      const result = await run(method, raw, { id });
      transport.send({ jsonrpc: '2.0', id, result });
    } catch (error) {
      const rpc =
        error instanceof ProtocolError ? { code: error.code, message: error.message } : toJsonRpcError(error);
      try {
        transport.send({ jsonrpc: '2.0', id, error: rpc });
      } catch {
        // The transport itself failed: its onError or onClose stops the server.
      }
    }
  };

  const notified = (method: string, raw: unknown): void => {
    if (!isHostNotification(method)) return;
    const parsed = HOST_NOTIFICATIONS[method].safeParse(raw);
    if (!parsed.success) return;
    if (method === 'exit') stopServer();
    else if (method === 'initialized') {
      if (phase === 'initializing') phase = 'ready';
    } else if (phase === 'ready' || phase === 'shutdown') {
      grantCredit(ctx, (parsed.data as { executionId: string }).executionId);
    }
  };

  transport.onMessage((value) => {
    try {
      const request = JsonRpcRequestSchema.safeParse(value);
      if (request.success) {
        void answer(request.data.id, request.data.method, request.data.params);
        return;
      }
      const notification = JsonRpcNotificationSchema.safeParse(value);
      if (notification.success) notified(notification.data.method, notification.data.params);
    } catch {
      // Nothing a message holds may break the server.
    }
  });
  // A framing error means the host's output is broken (the decoder reads nothing more), and a stopped reader means
  // it no longer listens: either way the conversation is over.
  transport.onError(stopServer);
  transport.onClose(stopServer);
  return { closed };
}
