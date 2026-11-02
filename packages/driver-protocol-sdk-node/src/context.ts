import { suiteError } from '@suite/contracts';
import type { ConnectParams, DriverDescriptor, DriverSession, ServerInfo } from '@suite/driver-api';
import type {
  DialectProfile,
  DRIVER_NOTIFICATIONS,
  DriverNotification,
  PROTOCOL_METHODS,
  ProtocolMethod,
} from '@suite/driver-api/protocol';

import type { Execution } from './execute';

// What the server's handlers share (WP 5.1 §3.9): the engines it serves, the sessions it opened, the executions in
// flight, and a way to notify the host. One context per `serveDriver` call; nothing here is global.

/** One engine the driver serves. Its id is `descriptor.info.engine`. */
export interface ServedEngine {
  descriptor: DriverDescriptor;
  /** Whether `introspector.tables` exists for this engine (initialize's `bulkTables`). Default false. */
  bulkTables?: boolean;
  /** The session's own dialect profile, sent in session.open's `profile`; null or absent sends none. */
  profileFor?(server: ServerInfo): DialectProfile | null;
}

/** A session this driver opened, under the id the host knows it by. */
export interface OpenSession {
  id: string;
  engine: ServedEngine;
  session: DriverSession;
  /** What it connected with, so `session.cancel` can open an auxiliary session the same way. */
  params: ConnectParams;
  /** Aborted when the session closes: the signal of its introspection and administration calls. */
  controller: AbortController;
}

/** The method's params and result, as the protocol's schemas parse them. */
export type ParamsOf<M extends ProtocolMethod> = (typeof PROTOCOL_METHODS)[M]['params']['_zod']['output'];
export type ResultOf<M extends ProtocolMethod> = (typeof PROTOCOL_METHODS)[M]['result']['_zod']['output'];
type NotificationOf<N extends DriverNotification> = (typeof DRIVER_NOTIFICATIONS)[N]['_zod']['output'];

export interface ServerContext {
  engines: ReadonlyMap<string, ServedEngine>;
  sessions: Map<string, OpenSession>;
  /** By the host's execution id. */
  executions: Map<string, Execution>;
  notify<N extends DriverNotification>(name: N, params: NotificationOf<N>): void;
  /** The most bytes one `rows.batch` carries, and the longest line the host reads. */
  limits: { batchBytes: number; messageBytes: number };
  /** Aborted when the server stops. */
  stopping: AbortSignal;
  /** Gives the next session id: `s1`, `s2`, … */
  nextSessionId(): string;
}

/** The request being answered: its JSON-RPC id is `introspect.statement`'s `requestId`. */
export interface Call {
  id: number | string;
}

export type Handler<M extends ProtocolMethod> = (
  ctx: ServerContext,
  params: ParamsOf<M>,
  call: Call,
) => Promise<ResultOf<M>>;

/** A JSON-RPC error that isn't a SuiteError: an unknown method, bad params. */
export class ProtocolError extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}

/** The session the host names, or NOT_FOUND: a call for a session this driver didn't open never reaches a driver. */
export function sessionFor(ctx: ServerContext, sessionId: string): OpenSession {
  const open = ctx.sessions.get(sessionId);
  if (!open) throw suiteError('NOT_FOUND', 'This driver has no such session');
  return open;
}

/** The engine the host names, or NOT_FOUND. */
export function engineFor(ctx: ServerContext, engine: string): ServedEngine {
  const served = ctx.engines.get(engine);
  if (!served) throw suiteError('NOT_FOUND', "This driver doesn't serve that engine");
  return served;
}
