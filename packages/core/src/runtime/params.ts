import type { Socket } from 'node:net';

import { suiteError, type ConnectionConfig, type Settings } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

export interface ConnectParamsInput {
  /** Plaintext, from the secret broker; lives only in the returned params. */
  password: string | null;
  /** The tunnel's local endpoint when SSH is used. */
  endpoint: { host: string; port: number } | null;
  readOnly: boolean;
  settings: Pick<Settings, 'connections.connectTimeoutSeconds' | 'query.statementTimeoutSeconds'>;
  applicationName: string;
  readFile(path: string): Promise<string>;
  /** The egress gate's sockets (suite principles §3.2), for a connection over TCP: direct or to the tunnel's end. */
  socketFactory?: () => Socket;
}

const TLS_FILES = {
  caFile: 'CA certificate',
  certFile: 'client certificate',
  keyFile: 'client key',
} as const;

/**
 * Refuses a connection with a cloud tunnel or cloud sign-in (WP 4.1): this core can't honour either, and ignoring them
 * would connect straight to `host` and send the stored password instead. Open and test call it before anything runs.
 * WP 5.19 removes it.
 */
export function refuseCloudConnection(config: Pick<ConnectionConfig, 'tunnel' | 'auth'>): void {
  if (config.tunnel || config.auth)
    throw suiteError('UNSUPPORTED', 'Cloud tunnels and cloud sign-in are not implemented yet (WP 5.19)', {
      data: { reason: config.tunnel ? 'tunnel' : 'auth' },
    });
}

/** Builds a driver's ConnectParams from a connection (spec 02 §7.2, WP 1.6 item 1). */
export async function buildConnectParams(
  config: Pick<
    ConnectionConfig,
    'host' | 'port' | 'socketPath' | 'user' | 'database' | 'file' | 'ssl' | 'options'
  >,
  input: ConnectParamsInput,
): Promise<ConnectParams> {
  const { ssl } = config;
  const tls = ssl.mode !== 'disable';
  const load = async (field: keyof typeof TLS_FILES): Promise<string | null> => {
    const path = ssl[field];
    if (!tls || path === null) return null;
    try {
      return await input.readFile(path);
    } catch {
      throw suiteError('IO_ERROR', `Cannot read the TLS ${TLS_FILES[field]} file ${path}`, {
        hint: 'Check that the file exists and is readable.',
      });
    }
  };
  const [ca, cert, key] = await Promise.all([load('caFile'), load('certFile'), load('keyFile')]);
  const statementTimeout = input.settings['query.statementTimeoutSeconds'];
  const socketPath = input.endpoint ? null : config.socketPath;
  return {
    host: input.endpoint ? input.endpoint.host : config.host,
    port: input.endpoint ? input.endpoint.port : config.port,
    socketPath,
    user: config.user,
    password: input.password,
    database: config.database,
    file: config.file,
    ssl: { mode: ssl.mode, ca, cert, key, servername: tls ? config.host : null },
    options: { ...config.options },
    readOnly: input.readOnly,
    applicationName: input.applicationName,
    connectTimeoutMs: input.settings['connections.connectTimeoutSeconds'] * 1000,
    statementTimeoutMs: statementTimeout > 0 ? statementTimeout * 1000 : null,
    ...(input.socketFactory && socketPath === null ? { socketFactory: input.socketFactory } : {}),
  };
}
