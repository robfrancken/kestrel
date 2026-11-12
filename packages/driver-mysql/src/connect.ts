import { checkServerIdentity, type TLSSocket } from 'node:tls';

import { suiteError } from '@suite/contracts';
import type { ConnectParams, ServerInfo } from '@suite/driver-api';
import { breaksEscaping } from '@suite/sql-tools';
import mysql, { type AuthPlugin, type Connection, type ConnectionOptions, type SslOptions } from 'mysql2';

import { ed25519AuthPlugin } from './auth/ed25519';
import { mapConnectionError, PublicKeyRetrievalRefused } from './errors';
import type { Flavor } from './flavor';
import { MysqlSession } from './session';
import { rawTypeCast } from './type-cast';

// `connect` (WP 1.2 item 2): one mysql2 connection per session, with lossless value settings, the TLS modes of
// WP 1.1, guarded RSA auth plugins, MariaDB's client_ed25519, and the server facts the dialect needs.

export { MysqlSession } from './session';

export interface MysqlServerInfo extends ServerInfo {
  flavor: Flavor;
  /**
   * `@@SESSION.sql_mode` at connect, read again after a statement that may change it (execute.ts); the dialect escapes
   * literals for NO_BACKSLASH_ESCAPES.
   */
  sqlMode: string;
  /**
   * WP 5.11: `@@partial_revokes` (MySQL 8.0.16 and later), read once at connect: while it is on, `%` and `_` in a
   * grant's database name are literal. False where the server has no such setting (older MySQL, MariaDB); null when it
   * couldn't be read.
   */
  partialRevokes?: boolean | null;
}

/** The status packets a guarded plugin sends to ask the server for its RSA public key. */
const KEY_REQUESTS: Record<string, Buffer> = {
  caching_sha2_password: Buffer.from([2]),
  sha256_password: Buffer.from([1]),
};

/**
 * mysql2's caching_sha2_password and sha256_password fetch the server's RSA key over plain TCP without asking.
 * That key isn't authenticated, so a man-in-the-middle can substitute its own and read the password. These wrappers
 * refuse the request unless the connection allows public key retrieval.
 */
function guardedPlugin(name: string, allowRetrieval: boolean): AuthPlugin {
  const factory = (mysql as unknown as { authPlugins: Record<string, (options: object) => AuthPlugin> })
    .authPlugins[name];
  if (!factory) throw suiteError('INTERNAL', `mysql2 has no ${name} plugin`);
  const request = KEY_REQUESTS[name] ?? Buffer.alloc(0);
  return (meta) => {
    const inner = factory({})(meta);
    return (data) => {
      const answer = inner(data);
      if (!allowRetrieval && Buffer.isBuffer(answer) && answer.equals(request))
        throw new PublicKeyRetrievalRefused(name);
      return answer;
    };
  };
}

function sslOptions(ssl: ConnectParams['ssl']): SslOptions | undefined {
  if (ssl.mode === 'disable') return undefined;
  const verify = ssl.mode === 'verify-ca' || ssl.mode === 'verify-full';
  const options: SslOptions = { rejectUnauthorized: verify, verifyIdentity: false };
  if (verify && ssl.ca) options.ca = ssl.ca;
  if (ssl.cert) options.cert = ssl.cert;
  if (ssl.key) options.key = ssl.key;
  return options;
}

const truthy = (value: string | undefined): boolean => /^(1|true|yes|on)$/i.test(value ?? '');

/**
 * WP 5.19 §3.5: a cloud sign-in's token is answered to `mysql_clear_password` (as RDS asks for an IAM user) only when
 * this connect has TLS options. `prefer`'s retry on plain TCP has none, so it never sends the token; every other
 * connection keeps mysql2's refusal of the plugin.
 */
function cleartextPlugins(params: ConnectParams, ssl: SslOptions | undefined): Record<string, AuthPlugin> {
  if (!params.cloudToken || !ssl) return {};
  const factory = (mysql as unknown as { authPlugins: Record<string, (options: object) => AuthPlugin> })
    .authPlugins['mysql_clear_password'];
  if (!factory) throw suiteError('INTERNAL', 'mysql2 has no mysql_clear_password plugin');
  return { mysql_clear_password: factory({}) };
}

/** mysql2's options for one connect; `ssl` is this attempt's TLS options (none on `prefer`'s plain retry). */
export function connectionOptions(params: ConnectParams, ssl: SslOptions | undefined): ConnectionOptions {
  const allowRetrieval = truthy(params.options['allowPublicKeyRetrieval']);
  const options: ConnectionOptions = {
    user: params.user ?? '',
    password: params.password ?? '',
    charset: params.options['charset'] || 'utf8mb4',
    connectTimeout: params.connectTimeoutMs,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    multipleStatements: false,
    rowsAsArray: true,
    typeCast: rawTypeCast,
    enableKeepAlive: true,
    connectAttributes: { program_name: params.applicationName },
    authPlugins: {
      caching_sha2_password: guardedPlugin('caching_sha2_password', allowRetrieval),
      sha256_password: guardedPlugin('sha256_password', allowRetrieval),
      client_ed25519: ed25519AuthPlugin(),
      ...cleartextPlugins(params, ssl),
    },
  };
  if (params.socketPath) options.socketPath = params.socketPath;
  else {
    const host = (options.host = params.host ?? 'localhost');
    const port = (options.port = params.port ?? 3306);
    const { socketFactory } = params;
    // The core's egress gate (suite principles §3.2). mysql2 doesn't connect a stream it's given, and sets keepalive
    // and no-delay only on sockets it opens itself, so the driver does all three. TLS upgrades over this socket.
    if (socketFactory)
      options.stream = () => {
        const socket = socketFactory();
        socket.setNoDelay(true);
        socket.setKeepAlive(true);
        return socket.connect(port, host);
      };
  }
  if (params.database) options.database = params.database;
  if (ssl) options.ssl = ssl;
  return options;
}

/** The part of mysql2's Connection this module patches; `startTLS` isn't in its typings. */
interface TlsUpgrade {
  startTLS(onSecure: (error?: Error) => void): void;
  stream: TLSSocket;
}

/**
 * verify-full: mysql2 checks the host name only when `host` isn't an IP address, and can't take a separate server
 * name (SSH tunnels connect to 127.0.0.1). The check runs here instead, after the CA check and before any
 * credentials are sent.
 */
function checkHostName(connection: Connection, servername: string): void {
  const target = connection as unknown as TlsUpgrade;
  const startTLS = target.startTLS.bind(connection);
  target.startTLS = (onSecure) =>
    startTLS((error) => {
      if (error) return onSecure(error);
      const identityError = checkServerIdentity(servername, target.stream.getPeerCertificate());
      onSecure(identityError);
    });
}

function open(params: ConnectParams, ssl: SslOptions | undefined, signal: AbortSignal): Promise<Connection> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(suiteError('CANCELLED', 'Connecting was cancelled.'));
    let connection: Connection;
    try {
      connection = mysql.createConnection(connectionOptions(params, ssl));
    } catch (error) {
      return reject(
        suiteError('INVALID_INPUT', error instanceof Error ? error.message : 'Invalid connection settings.'),
      );
    }
    if (ssl && params.ssl.mode === 'verify-full')
      checkHostName(connection, params.ssl.servername || params.host || 'localhost');
    const onAbort = () => {
      connection.destroy();
      reject(suiteError('CANCELLED', 'Connecting was cancelled.'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
    connection.once('connect', () => {
      signal.removeEventListener('abort', onAbort);
      connection.removeAllListeners('error');
      resolve(connection);
    });
    connection.once('error', (error: Error) => {
      signal.removeEventListener('abort', onAbort);
      connection.destroy();
      reject(error);
    });
  });
}

const isNoTlsSupport = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (error as { code?: unknown }).code === 'HANDSHAKE_NO_SSL_SUPPORT';

export async function connectMysql(
  params: ConnectParams,
  signal: AbortSignal,
  flavor: Flavor,
): Promise<MysqlSession> {
  // mysql2 sends the character set in the handshake, so it's the session's from the start. One whose multi-byte
  // characters can end in 0x5C (`\`) breaks the escaping of quotes; the startup rule refuses SET NAMES to it too.
  if (breaksEscaping(params.options['charset'] ?? ''))
    throw suiteError(
      'INVALID_INPUT',
      "The character set can't be big5, cp932, gb18030, gbk or sjis: they break the escaping of quotes",
      { hint: 'Choose another character set for the connection, such as utf8mb4' },
    );
  let connection: Connection;
  try {
    connection = await open(params, sslOptions(params.ssl), signal).catch((error: unknown) => {
      // prefer: fall back to plain TCP when the server has no TLS at all.
      if (params.ssl.mode === 'prefer' && isNoTlsSupport(error)) return open(params, undefined, signal);
      throw error;
    });
  } catch (error) {
    throw mapConnectionError(error);
  }
  const session = new MysqlSession(connection, flavor);
  try {
    await session.readServer();
    if (params.readOnly) await session.query('SET SESSION TRANSACTION READ ONLY');
    if (params.statementTimeoutMs !== null && params.statementTimeoutMs > 0) {
      await session.query(
        session.server.flavor === 'mariadb'
          ? `SET SESSION max_statement_time = ${params.statementTimeoutMs / 1000}`
          : `SET SESSION max_execution_time = ${Math.round(params.statementTimeoutMs)}`,
      );
    }
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
    return session;
  } catch (error) {
    await session.close().catch(() => undefined);
    throw mapConnectionError(error);
  }
}
