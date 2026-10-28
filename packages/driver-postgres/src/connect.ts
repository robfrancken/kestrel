import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import pg from 'pg';

import { mapConnectionError } from './errors';
import { postgresProfile } from './profiles/postgres';
import { RAW_TYPES } from './raw-types';
import { PostgresSession } from './session';

// Opening a session (spec 02 §7.2, WP 1.1 item 2): client options, TLS modes, per-client raw type parsing,
// timeouts, keepalive and read-only sessions.

type SslOptions = Exclude<pg.ClientConfig['ssl'], boolean | undefined>;

const NO_SSL_MESSAGE = 'The server does not support SSL connections';

function sslOptions(params: ConnectParams): SslOptions | false {
  const { mode, ca, cert, key, servername } = params.ssl;
  if (mode === 'disable') return false;
  const options: SslOptions = { rejectUnauthorized: mode === 'verify-ca' || mode === 'verify-full' };
  if (mode === 'verify-ca' || mode === 'verify-full') {
    if (ca) options.ca = ca;
    // verify-ca checks the chain only; Node's default identity check is what verify-full adds.
    if (mode === 'verify-ca') options.checkServerIdentity = () => undefined;
    else if (servername) options.servername = servername;
  }
  if (cert) options.cert = cert;
  if (key) options.key = key;
  return options;
}

export function pgClientConfig(params: ConnectParams, how: { plain?: boolean } = {}): pg.ClientConfig {
  const settings = postgresProfile.startup(params).options;
  const config: pg.ClientConfig = {
    host: params.socketPath ?? params.host ?? 'localhost',
    port: params.port ?? 5432,
    application_name: params.applicationName,
    connectionTimeoutMillis: params.connectTimeoutMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl: how.plain ? false : sslOptions(params),
    types: RAW_TYPES,
    options: settings.join(' '),
  };
  // The core's egress gate (suite principles §3.2): pg connects the socket itself and upgrades TLS over it. A Unix
  // socket keeps pg's own path, including a host that names the socket's folder (as libpq reads it).
  const { socketFactory } = params;
  if (socketFactory && !config.host?.startsWith('/')) config.stream = () => socketFactory();
  if (params.user !== null) config.user = params.user;
  if (params.password !== null) config.password = params.password;
  if (params.database !== null) config.database = params.database;
  if (params.statementTimeoutMs !== null) config.statement_timeout = params.statementTimeoutMs;
  return config;
}

async function open(config: pg.ClientConfig, signal: AbortSignal): Promise<pg.Client> {
  const client = new pg.Client(config);
  // A socket error before `connect` settles also rejects it; this keeps it from becoming an uncaught event.
  client.on('error', () => undefined);
  const aborted = () => {
    client.connection.stream.destroy();
  };
  signal.addEventListener('abort', aborted, { once: true });
  try {
    await client.connect();
    return client;
  } catch (error) {
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
    throw mapConnectionError(error);
  } finally {
    signal.removeEventListener('abort', aborted);
  }
}

export async function connectPostgres(params: ConnectParams, signal: AbortSignal): Promise<PostgresSession> {
  const cancelSockets = params.socketPath === null ? params.socketFactory : undefined;
  if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
  let client: pg.Client;
  try {
    client = await open(pgClientConfig(params), signal);
  } catch (error) {
    // prefer: try TLS, and fall back to a plain connection only when the server says it has no TLS.
    if (params.ssl.mode !== 'prefer' || (error as Error).message !== NO_SSL_MESSAGE) throw error;
    client = await open(pgClientConfig(params, { plain: true }), signal);
  }
  try {
    return await PostgresSession.start(client, postgresProfile, cancelSockets);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw mapConnectionError(error);
  }
}
