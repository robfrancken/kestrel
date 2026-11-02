import { isIP } from 'node:net';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import pg from 'pg';

import { mapConnectionError } from './errors';
import { profileNamed } from './profiles';
import { detectProfile, redshiftStartupHint } from './profiles/detect';
import { postgresProfile } from './profiles/postgres';
import type { PostgresProfile, ProfileId, StartupPlan } from './profiles/types';
import { RAW_TYPES } from './raw-types';
import { PostgresSession } from './session';

// Opening a session (spec 02 §7.2, WP 1.1 item 2): client options, TLS modes, per-client raw type parsing,
// timeouts, keepalive and read-only sessions. The engine's profile gives the startup settings, and the server's
// startup parameters pick the session's profile (WP 5.6, profiles/detect.ts).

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

/** A Unix socket, or a host that is this computer as written (never resolved): localhost or a loopback address. */
function reachesThisComputer(params: ConnectParams): boolean {
  if (params.socketPath !== null) return true;
  const host = (params.host ?? '').toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (host === 'localhost') return true;
  return isIP(host) === 4 ? host.startsWith('127.') : host === '::1';
}

export function pgClientConfig(
  params: ConnectParams,
  how: { plain?: boolean; profile?: PostgresProfile } = {},
): pg.ClientConfig {
  const startup = (how.profile ?? postgresProfile).startup(params);
  const config: pg.ClientConfig = {
    host: params.socketPath ?? params.host ?? 'localhost',
    port: params.port ?? 5432,
    application_name: params.applicationName,
    connectionTimeoutMillis: params.connectTimeoutMs,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl: how.plain ? false : sslOptions(params),
    types: RAW_TYPES,
  };
  if (startup.options.length > 0) config.options = startup.options.join(' ');
  // The core's egress gate (suite principles §3.2): pg connects the socket itself and upgrades TLS over it. A Unix
  // socket keeps pg's own path, including a host that names the socket's folder (as libpq reads it).
  const { socketFactory } = params;
  if (socketFactory && !config.host?.startsWith('/')) config.stream = () => socketFactory();
  if (params.user !== null) config.user = params.user;
  if (params.password !== null) config.password = params.password;
  if (params.database !== null) config.database = params.database;
  if (params.statementTimeoutMs !== null && startup.statementTimeoutAtStartup)
    config.statement_timeout = params.statementTimeoutMs;
  return config;
}

/** Settings a profile sends once connected (StartupPlan.afterConnect), each through set_config with bound values. */
export async function applySettings(client: pg.Client, settings: StartupPlan['afterConnect']): Promise<void> {
  for (const { name, value } of settings)
    await client.query('SELECT set_config($1, $2, false)', [name, value]);
}

interface Opened {
  client: pg.Client;
  /** The ParameterStatus messages the server sent while connecting. */
  parameters: Map<string, string>;
}

async function open(config: pg.ClientConfig, signal: AbortSignal): Promise<Opened> {
  const client = new pg.Client(config);
  const parameters = new Map<string, string>();
  const parameterStatus = (message: { parameterName: string; parameterValue: string }) => {
    parameters.set(message.parameterName, message.parameterValue);
  };
  client.connection.on('parameterStatus', parameterStatus);
  // A socket error before `connect` settles also rejects it; this keeps it from becoming an uncaught event.
  client.on('error', () => undefined);
  const aborted = () => {
    client.connection.stream.destroy();
  };
  signal.addEventListener('abort', aborted, { once: true });
  try {
    await client.connect();
    return { client, parameters };
  } catch (error) {
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
    throw mapConnectionError(error);
  } finally {
    signal.removeEventListener('abort', aborted);
    // Detection reads the parameters the server sends while connecting; later ones (a SET) change nothing.
    client.connection.off('parameterStatus', parameterStatus);
  }
}

/**
 * A session of `engine`. The startup packet carries the engine's own settings, since it goes out before the server is
 * known; the session is built with the profile its startup parameters pick (detectProfile), or refused before any
 * query runs.
 */
export async function connectPostgres(
  params: ConnectParams,
  signal: AbortSignal,
  engine: ProfileId = 'postgres',
): Promise<PostgresSession> {
  const cancelSockets = params.socketPath === null ? params.socketFactory : undefined;
  if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
  const own = profileNamed(engine, engine);
  const plaintext = own.plaintext === 'any' || reachesThisComputer(params);
  if (params.ssl.mode === 'disable' && !plaintext)
    throw suiteError(
      'INVALID_INPUT',
      `${own.info.displayName} connections without TLS go only to a server on this computer.`,
      { hint: 'Choose a TLS mode such as verify-full, or connect through an SSH tunnel.' },
    );
  // A PostgreSQL connection that Redshift refuses at the startup packet says which engine to choose.
  const hinted = (error: unknown) =>
    engine === 'postgres' ? redshiftStartupHint(mapConnectionError(error), own.startup(params)) : error;
  let opened: Opened;
  try {
    opened = await open(pgClientConfig(params, { profile: own }), signal);
  } catch (error) {
    // prefer: try TLS, and fall back to a plain connection only when the server says it has no TLS, and the
    // profile lets plain text go there.
    if (params.ssl.mode !== 'prefer' || !plaintext || (error as Error).message !== NO_SSL_MESSAGE)
      throw hinted(error);
    // A cloud sign-in's token goes over TLS only (WP 5.19 §3.5), as MySQL's cleartext guard does.
    if (params.cloudToken)
      throw suiteError(
        'TLS_ERROR',
        'The server has no TLS, and a cloud sign-in’s token is sent only over TLS.',
        {
          hint: 'Turn on TLS on the server, or sign in with a password.',
        },
      );
    try {
      opened = await open(pgClientConfig(params, { plain: true, profile: own }), signal);
    } catch (plain) {
      throw hinted(plain);
    }
  }
  const { client, parameters } = opened;
  try {
    const profile = profileNamed(detectProfile(parameters, engine), engine);
    await applySettings(client, own.startup(params).afterConnect);
    return await PostgresSession.start(client, profile, cancelSockets);
  } catch (error) {
    await client.end().catch(() => undefined);
    throw mapConnectionError(error);
  }
}
