import { suiteError, type SuiteError } from '@suite/contracts';
import type { DriverSession, IntrospectOptions, Introspector, ServerInfo } from '@suite/driver-api';
import type { ProtocolMethod } from '@suite/driver-api/protocol';

import type { ParamsOf, ProtocolClient, ResultOf } from '../client';
import { CLOSE_TIMEOUT_MS, UNSIGNALLED_TIMEOUT_MS } from '../limits';
import { executeRemote, trackSession } from './stream';

// A session an external driver holds (WP 5.1 §3.4.2): each DriverSession and Introspector call is a protocol request
// by the driver's session id. A call with no signal times out after 120 s, and the session is then lost and closed.
// The session stops being alive on `session.lost`, when the driver stops, on such a timeout, and on close. Closing
// sends `session.close`, closes the relay and lets the session's secrets go.

export interface RemoteSessionInit {
  client: ProtocolClient;
  sessionId: string;
  server: ServerInfo;
  backendId: string | null;
  /** The engine's `introspector.tables` exists (the handshake's `bulkTables`). */
  bulkTables: boolean;
  databaseSwitchInSession: boolean;
  schemas: boolean;
  /** Called once, when the session is closed or lost: the relay closes and the secrets go. */
  release(): void;
}

export interface RemoteSession extends DriverSession {
  readonly sessionId: string;
  /** A call with no signal: 120 s, then the session is lost. */
  call<M extends ProtocolMethod>(
    method: M,
    params: ParamsOf<M>,
    opts?: IntrospectOptions & { signal?: AbortSignal },
  ): Promise<ResultOf<M>>;
}

export function createRemoteSession(init: RemoteSessionInit): RemoteSession {
  const { client, sessionId } = init;
  let alive = true;
  let released = false;
  let transaction: ReturnType<DriverSession['transactionState']> = 'idle';

  const release = (): void => {
    alive = false;
    if (released) return;
    released = true;
    untrack();
    offClose();
    init.release();
  };
  const untrack = trackSession(client, sessionId, () => release());
  const offClose = client.onClose(() => release());

  const ensureAlive = (): void => {
    if (!alive || client.closed) throw suiteError('CONNECTION_LOST', 'The driver’s session has ended');
  };

  async function close(): Promise<void> {
    if (released) return;
    alive = false;
    await client
      .request('session.close', { sessionId }, { timeoutMs: CLOSE_TIMEOUT_MS })
      .catch(() => undefined)
      .finally(release);
  }

  async function call<M extends ProtocolMethod>(
    method: M,
    params: ParamsOf<M>,
    opts?: IntrospectOptions & { signal?: AbortSignal },
  ): Promise<ResultOf<M>> {
    ensureAlive();
    try {
      return await client.request(method, params, {
        // A call with a signal ends when its caller says; one without gives up after 120 s.
        ...(opts?.signal ? { signal: opts.signal } : { timeoutMs: UNSIGNALLED_TIMEOUT_MS }),
        ...(opts?.onStatement ? { onStatement: (statement) => opts.onStatement?.(statement) } : {}),
      });
    } catch (error) {
      if ((error as SuiteError).code === 'TIMEOUT') void close();
      throw error;
    }
  }

  const id = { sessionId };
  const introspector: Introspector = {
    databases: (opts) => call('introspect.databases', id, opts),
    schemas: (database, opts) => call('introspect.schemas', { ...id, database }, opts),
    objects: (scope, kinds, opts) =>
      call('introspect.objects', { ...id, scope, ...(kinds === undefined ? {} : { kinds }) }, opts),
    table: (ref, opts) => call('introspect.table', { ...id, ref }, opts),
    ...(init.bulkTables
      ? { tables: (scope, opts) => call('introspect.tables', { ...id, scope }, opts) }
      : {}),
    ddl: (ref, opts) => call('introspect.ddl', { ...id, ref }, opts),
    completion: (scope, opts) => call('introspect.completion', { ...id, scope }, opts),
    types: (database, opts) => call('introspect.types', { ...id, database }, opts),
    estimateCount: (ref, opts) => call('introspect.estimateCount', { ...id, ref }, opts),
  };

  return {
    sessionId,
    server: init.server,
    backendId: init.backendId,
    introspector,
    call,
    async execute(sql, opts) {
      ensureAlive();
      const answer = await executeRemote(client, sessionId, sql, opts, () => void close());
      transaction = answer.transaction;
      return answer.result;
    },
    transactionState: () => transaction,
    currentDatabase: async () => (await call('session.currentDatabase', id)).name,
    currentSchema: async () => (await call('session.currentSchema', id)).name,
    ...(init.databaseSwitchInSession
      ? { useDatabase: async (name: string) => void (await call('session.useDatabase', { ...id, name })) }
      : {}),
    ...(init.schemas
      ? { setSchema: async (name: string) => void (await call('session.setSchema', { ...id, name })) }
      : {}),
    isAlive: () => alive && !client.closed,
    close,
  };
}
