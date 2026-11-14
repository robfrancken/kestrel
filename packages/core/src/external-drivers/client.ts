import { suiteError, type SuiteError, type SuiteErrorException } from '@suite/contracts';
import type { IntrospectionStatement } from '@suite/driver-api';
import {
  DRIVER_NOTIFICATIONS,
  EXTERNAL_DRIVER_PROTOCOL_VERSION,
  fromJsonRpcError,
  HOST_NOTIFICATIONS,
  JsonRpcResponseSchema,
  MAX_MESSAGE_BYTES,
  negotiateProtocol,
  PROTOCOL_METHODS,
  type DriverNotification,
  type HostNotification,
  type ProtocolMethod,
  type ProtocolTransport,
} from '@suite/driver-api/protocol';
import { cutUtf8 } from '../util/utf8';
import {
  ERROR_MESSAGE_MAX_BYTES,
  LATE_CALLS_MAX,
  STATEMENT_SQL_MAX_BYTES,
  STATEMENTS_PER_CALL_MAX,
  VIOLATION_MAX_CHARS,
} from './limits';
import { cleanError, cleanResult } from './secrets';

// The host's end of external driver protocol 1.0 (WP 5.1 §3.3): JSON-RPC requests over a transport, every message
// from the driver parsed before anything uses it. A violation (a line that isn't a message, a request from the
// driver, a response to an id never sent, a result that fails its schema, a notification it doesn't know or that the
// negotiated version doesn't have) is reported once, ends the connection, and fails every pending call with
// CONNECTION_LOST. Nothing is resynchronised. Every text the driver sends is redacted and cut here: error texts,
// introspection statements, the server's version and flavor, a result's command, the driver's name and version.

/** A schema's parsed and accepted types, read off zod's own `_zod` so the core needs no zod import. */
type Output<S> = S extends { _zod: { output: infer O } } ? O : never;
type Input<S> = S extends { _zod: { input: infer I } } ? I : never;

export type ParamsOf<M extends ProtocolMethod> = Input<(typeof PROTOCOL_METHODS)[M]['params']>;
export type ResultOf<M extends ProtocolMethod> = Output<(typeof PROTOCOL_METHODS)[M]['result']>;
export type NotificationOf<N extends DriverNotification> = Output<(typeof DRIVER_NOTIFICATIONS)[N]>;

export interface RequestOptions<M extends ProtocolMethod> {
  /** Rejects with TIMEOUT after this long; a late answer is then dropped, or handed to `onLate`. */
  timeoutMs?: number;
  /** Aborting rejects the call with CANCELLED; a late answer then goes the same way as after a timeout. */
  signal?: AbortSignal;
  /** A result that arrives after the call gave up (a late `session.open`'s session, to close). */
  onLate?: (result: ResultOf<M>) => void;
  /** Each `introspect.statement` the driver reports for this call, redacted and cut. */
  onStatement?: (statement: IntrospectionStatement) => void;
}

export interface ProtocolClient {
  /** The handshake: `initialize`, the version and engines checked, then `initialized`. UNSUPPORTED on a mismatch. */
  initialize(engines: readonly string[]): Promise<{
    protocol: string;
    driver: { name: string; version: string };
    engines: { id: string; bulkTables: boolean }[];
  }>;
  request<M extends ProtocolMethod>(
    method: M,
    params: ParamsOf<M>,
    opts?: RequestOptions<M>,
  ): Promise<ResultOf<M>>;
  notify<N extends HostNotification>(name: N, params: Input<(typeof HOST_NOTIFICATIONS)[N]>): void;
  /** Parsed notifications from the driver, for the adapter's sessions and executions. */
  onNotification<N extends Exclude<DriverNotification, 'introspect.statement'>>(
    name: N,
    cb: (params: NotificationOf<N>) => void,
  ): () => void;
  /** Called once when the connection ends, with the error every pending call got. */
  onClose(cb: (error: SuiteError) => void): () => void;
  /** Reports a protocol violation the adapter found: logged once, the connection ends. */
  violation(reason: string): void;
  /** Ends the connection; every pending call rejects with `error`. */
  close(error: SuiteError): void;
  readonly closed: boolean;
  /** The text redactor the client was made with, for the adapter's own texts. */
  redact: (text: string) => string;
}

export interface ClientOptions {
  redact: (text: string) => string;
  /** A violation's reason, redacted and cut, once per connection. */
  onViolation: (reason: string) => void;
  maxMessageBytes?: number;
}

/** The messages each protocol version has. 1.0 is the only one: every method and notification of the protocol. */
const VERSION_MESSAGES: Readonly<
  Record<string, { methods: ReadonlySet<string>; notifications: ReadonlySet<string> }>
> = {
  '1.0': {
    methods: new Set(Object.keys(PROTOCOL_METHODS)),
    notifications: new Set(Object.keys(DRIVER_NOTIFICATIONS)),
  },
};

interface Pending {
  method: ProtocolMethod;
  /** The statement a call runs, so an error's position can point into it. */
  sql?: string;
  /** Settled already: a timeout or an abort gave up on it, and its answer is late. */
  late: boolean;
  resolve(result: unknown): void;
  reject(error: unknown): void;
  onLate?(result: unknown): void;
  onStatement?(statement: IntrospectionStatement): void;
  statements: number;
  timer?: ReturnType<typeof setTimeout>;
}

/** When an introspection statement started: an ISO 8601 timestamp, nothing else (review of #480). */
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:?\d{2})?$/;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export function createProtocolClient(transport: ProtocolTransport, opts: ClientOptions): ProtocolClient {
  const pending = new Map<number, Pending>();
  /** The ids of calls that gave up, oldest first. */
  const late = new Set<number>();
  const listeners = new Map<string, Set<(params: never) => void>>();
  const closers = new Set<(error: SuiteError) => void>();
  let nextId = 1;
  let version: string | null = null;
  let closed = false;
  /** What closed the client: a call made after it fails with this too (a violation stays a violation). */
  let closedWith: SuiteError | null = null;
  let violated = false;

  const lost = (reason: 'protocol' | 'exited', message: string): SuiteErrorException =>
    suiteError('CONNECTION_LOST', message, { data: { reason } });

  /** A fresh copy of `error` for each call it fails. */
  const failure = (error: SuiteError): SuiteErrorException =>
    suiteError(error.code, error.message, error.data === undefined ? {} : { data: error.data });

  function close(error: SuiteError): void {
    if (closed) return;
    closed = true;
    closedWith = error;
    for (const call of pending.values()) {
      if (call.timer) clearTimeout(call.timer);
      if (!call.late) call.reject(failure(error));
    }
    pending.clear();
    late.clear();
    for (const cb of [...closers]) cb(error);
    transport.close();
  }

  function violation(reason: string): void {
    if (violated || closed) return;
    violated = true;
    opts.onViolation(opts.redact(reason).slice(0, VIOLATION_MAX_CHARS));
    close(lost('protocol', 'The driver broke the protocol and was stopped'));
  }

  function onResponse(message: Output<typeof JsonRpcResponseSchema>): void {
    const id = message.id;
    const call = typeof id === 'number' ? pending.get(id) : undefined;
    if (!call) return violation(`A response to an id never sent: ${JSON.stringify(id)}`);
    // A result that fails its schema stays pending, so the violation fails it with the rest.
    const parsed = 'error' in message ? null : PROTOCOL_METHODS[call.method].result.safeParse(message.result);
    if (parsed && !parsed.success) return violation(`The result of ${call.method} doesn't match its schema`);
    pending.delete(id as number);
    late.delete(id as number);
    if (call.timer) clearTimeout(call.timer);
    if (!parsed) {
      if (!call.late && 'error' in message)
        call.reject(cleanError(fromJsonRpcError(message.error, call.sql), opts.redact));
      return;
    }
    const result = cleanResult(call.method, parsed.data, opts.redact);
    if (call.late) call.onLate?.(result);
    else call.resolve(result);
  }

  function onStatement(params: NotificationOf<'introspect.statement'>): void {
    const call = typeof params.requestId === 'number' ? pending.get(params.requestId) : undefined;
    if (!call || !/^(introspect|admin)\./.test(call.method))
      return violation('An introspection statement for no pending introspection call');
    const { statement } = params;
    if (!TIMESTAMP.test(statement.startedAt))
      return violation('An introspection statement whose startedAt isn’t a timestamp');
    if (call.late || call.statements >= STATEMENTS_PER_CALL_MAX) return;
    call.statements++;
    call.onStatement?.({
      ...statement,
      sql: cutUtf8(opts.redact(statement.sql), STATEMENT_SQL_MAX_BYTES),
      error: statement.error === null ? null : cutUtf8(opts.redact(statement.error), ERROR_MESSAGE_MAX_BYTES),
    });
  }

  function onNotification(method: string, params: unknown): void {
    if (version === null || !VERSION_MESSAGES[version]?.notifications.has(method))
      return violation(`A notification the negotiated protocol doesn't have: ${method}`);
    const parsed = DRIVER_NOTIFICATIONS[method as DriverNotification].safeParse(params);
    if (!parsed.success) return violation(`The params of ${method} don't match its schema`);
    if (method === 'introspect.statement')
      return onStatement(parsed.data as NotificationOf<'introspect.statement'>);
    for (const cb of [...(listeners.get(method) ?? [])]) (cb as (params: unknown) => void)(parsed.data);
  }

  transport.onMessage((value) => {
    if (closed) return;
    if (!isRecord(value) || value['jsonrpc'] !== '2.0')
      return violation('A line that is not a JSON-RPC message');
    if ('method' in value) {
      if ('id' in value) return violation('A request from the driver');
      return onNotification(String(value['method']), value['params']);
    }
    const response = JsonRpcResponseSchema.safeParse(value);
    if (!response.success) return violation('A message that is neither a response nor a notification');
    onResponse(response.data);
  });
  transport.onError((error) => violation(error.message));
  transport.onClose(() => close(lost('exited', 'The driver stopped')));

  function request<M extends ProtocolMethod>(
    method: M,
    params: ParamsOf<M>,
    options: RequestOptions<M> = {},
  ): Promise<ResultOf<M>> {
    if (closedWith) return Promise.reject(failure(closedWith));
    if (method !== 'initialize' && (version === null || !VERSION_MESSAGES[version]?.methods.has(method)))
      return Promise.reject(suiteError('UNSUPPORTED', `The driver’s protocol version has no ${method}`));
    const id = nextId++;
    return new Promise<ResultOf<M>>((resolve, reject) => {
      const call: Pending = {
        method,
        late: false,
        resolve,
        reject,
        statements: 0,
        ...(typeof (params as { sql?: unknown }).sql === 'string'
          ? { sql: (params as { sql: string }).sql }
          : {}),
        ...(options.onLate ? { onLate: options.onLate } : {}),
        ...(options.onStatement ? { onStatement: options.onStatement } : {}),
      };
      const giveUp = (error: SuiteErrorException): void => {
        if (call.late || !pending.has(id)) return;
        call.late = true;
        if (call.timer) clearTimeout(call.timer);
        // Kept for its late answer, up to a bound: past it the oldest is let go, and an answer to it is a violation.
        late.add(id);
        if (late.size > LATE_CALLS_MAX) {
          const oldest = late.values().next().value as number;
          late.delete(oldest);
          pending.delete(oldest);
        }
        reject(error);
      };
      if (options.timeoutMs !== undefined)
        call.timer = setTimeout(
          () => giveUp(suiteError('TIMEOUT', `The driver didn’t answer ${method} in time`)),
          options.timeoutMs,
        );
      options.signal?.addEventListener('abort', () => giveUp(suiteError('CANCELLED', 'Cancelled')), {
        once: true,
      });
      pending.set(id, call);
      if (options.signal?.aborted) giveUp(suiteError('CANCELLED', 'Cancelled'));
      transport.send({ jsonrpc: '2.0', id, method, params });
    });
  }

  return {
    async initialize(engines) {
      if (version !== null) throw suiteError('INTERNAL', 'The driver is already initialized');
      const answer = await request('initialize', {
        protocol: EXTERNAL_DRIVER_PROTOCOL_VERSION,
        maxMessageBytes: opts.maxMessageBytes ?? MAX_MESSAGE_BYTES,
      });
      const negotiated = negotiateProtocol(EXTERNAL_DRIVER_PROTOCOL_VERSION, answer.protocol);
      const served = answer.engines.map((engine) => engine.id).sort();
      const failed = (reason: 'protocol' | 'handshake', message: string): never => {
        const error = suiteError('UNSUPPORTED', message, { data: { reason } });
        close(error);
        throw error;
      };
      if (negotiated === null || !VERSION_MESSAGES[negotiated])
        failed(
          'protocol',
          `The driver answered protocol ${opts.redact(answer.protocol)}; this host speaks ${EXTERNAL_DRIVER_PROTOCOL_VERSION}`,
        );
      if (served.join('\n') !== [...engines].sort().join('\n'))
        failed('handshake', 'The driver serves other engines than its manifest lists');
      version = negotiated;
      transport.send({ jsonrpc: '2.0', method: 'initialized', params: {} });
      return { protocol: negotiated!, driver: answer.driver, engines: answer.engines };
    },
    request,
    notify(name, params) {
      if (closed) return;
      transport.send({ jsonrpc: '2.0', method: name, params });
    },
    onNotification(name, cb) {
      const set = listeners.get(name) ?? new Set();
      listeners.set(name, set);
      set.add(cb);
      return () => set.delete(cb);
    },
    onClose(cb) {
      closers.add(cb);
      return () => closers.delete(cb);
    },
    violation,
    close,
    get closed() {
      return closed;
    },
    redact: opts.redact,
  };
}
