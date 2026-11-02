import { suiteError, type DriverCapabilities } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import { EXTERNAL_DRIVER_FEATURES, JSON_RPC_CODES, type WireConnectParams } from '@suite/driver-api/protocol';

import {
  engineFor,
  ProtocolError,
  sessionFor,
  type Handler,
  type OpenSession,
  type ResultOf,
  type ServerContext,
} from './context';
import { failExecutions } from './execute';

// Sessions over the protocol (WP 5.1 §3.3.2, docs/protocols/external-driver.md §5.2): `session.open` connects with
// the host's params and keeps the session under an id of the driver's own; the other `session.*` methods find it by
// that id. What goes back is only what protocol 1.0 carries: ServerInfo without `managed`, capabilities without
// backup programs, security DDL or features outside EXTERNAL_DRIVER_FEATURES.

const EXTERNAL: ReadonlySet<string> = new Set(EXTERNAL_DRIVER_FEATURES);

/**
 * `ConnectParams` from the wire: no socket factory or fetch, `upstream` dropped. Behind a relay `host` and `port`
 * are the relay's, so a TLS name the host didn't set defaults to the configured host (§5.2).
 */
export function toConnectParams(wire: WireConnectParams): ConnectParams {
  const { upstream, ...params } = wire;
  if (upstream !== null && params.ssl.servername === null)
    return { ...params, ssl: { ...params.ssl, servername: upstream.host } };
  return params;
}

/**
 * A descriptor's capabilities as protocol 1.0 carries them: each field it has, copied by name (so nothing newer leaks
 * through), no backup programs and no security DDL. `features` keeps only protocol 1.0's, and stays absent when it was.
 */
export function toWireCapabilities(c: DriverCapabilities): ResultOf<'session.open'>['capabilities'] {
  const wire: ResultOf<'session.open'>['capabilities'] = {
    schemas: c.schemas,
    multipleDatabases: c.multipleDatabases,
    databaseSwitchInSession: c.databaseSwitchInSession,
    transactionalDdl: c.transactionalDdl,
    returning: c.returning,
    cancel: c.cancel,
    explain: c.explain,
    columnReorder: c.columnReorder,
    objectKinds: [...c.objectKinds],
    backup: null,
    identifierMaxLength: c.identifierMaxLength,
  };
  if (c.savepoints !== undefined) wire.savepoints = c.savepoints;
  if (c.features !== undefined)
    wire.features = c.features.filter((feature): feature is (typeof EXTERNAL_DRIVER_FEATURES)[number] =>
      EXTERNAL.has(feature),
    );
  return wire;
}

/** Ends a session's executions and calls, forgets it, then closes it. Never throws. */
export async function closeSession(ctx: ServerContext, open: OpenSession, reason: string): Promise<void> {
  ctx.sessions.delete(open.id);
  failExecutions(ctx, open.id, suiteError('CANCELLED', reason), true);
  open.controller.abort();
  try {
    await open.session.close();
  } catch {
    // Closing is best effort: the session is forgotten either way.
  }
}

export const openSession: Handler<'session.open'> = async (ctx, { engine, params: wire }) => {
  const served = engineFor(ctx, engine);
  const params = toConnectParams(wire);
  const session = await served.descriptor.connect(params, ctx.stopping);
  const open: OpenSession = {
    id: ctx.nextSessionId(),
    engine: served,
    session,
    params,
    controller: new AbortController(),
  };
  if (ctx.stopping.aborted) {
    await closeSession(ctx, open, 'The driver is stopping');
    throw suiteError('CANCELLED', 'The driver is stopping');
  }
  ctx.sessions.set(open.id, open);
  const { version, versionNumber, flavor } = session.server;
  const server = { version, versionNumber, flavor };
  const profile = served.profileFor?.(session.server) ?? null;
  return {
    sessionId: open.id,
    server,
    backendId: session.backendId,
    capabilities: toWireCapabilities(served.descriptor.capabilitiesFor(session.server)),
    ...(profile === null ? {} : { profile }),
  };
};

const missing = (method: string): ProtocolError =>
  new ProtocolError(JSON_RPC_CODES.methodNotFound, `This session has no ${method}`);

export const sessionHandlers = {
  'session.open': openSession,
  'session.currentDatabase': async (ctx, { sessionId }) => ({
    name: await sessionFor(ctx, sessionId).session.currentDatabase(),
  }),
  'session.currentSchema': async (ctx, { sessionId }) => ({
    name: await sessionFor(ctx, sessionId).session.currentSchema(),
  }),
  'session.useDatabase': async (ctx, { sessionId, name }) => {
    const { session } = sessionFor(ctx, sessionId);
    if (!session.useDatabase) throw missing('useDatabase');
    await session.useDatabase(name);
    return {};
  },
  'session.setSchema': async (ctx, { sessionId, name }) => {
    const { session } = sessionFor(ctx, sessionId);
    if (!session.setSchema) throw missing('setSchema');
    await session.setSchema(name);
    return {};
  },
  'session.close': async (ctx, { sessionId }) => {
    await closeSession(ctx, sessionFor(ctx, sessionId), 'The session was closed');
    return {};
  },
} satisfies {
  [
    M in
      | 'session.open'
      | 'session.currentDatabase'
      | 'session.currentSchema'
      | 'session.useDatabase'
      | 'session.setSchema'
      | 'session.close'
  ]: Handler<M>;
};
