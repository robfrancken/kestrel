import type { Socket } from 'node:net';

import { suiteError, type ConnectionConfig, type Settings } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

export interface ConnectParamsInput {
  /** Plaintext, from the secret broker; lives only in the returned params. */
  password: string | null;
  /** The tunnel's local endpoint, SSH's or a cloud tunnel's. */
  endpoint: { host: string; port: number } | null;
  /** WP 5.19: `password` is this cloud sign-in's token (a MySQL driver then answers cleartext only over TLS). */
  cloudToken?: ConnectParams['cloudToken'];
  readOnly: boolean;
  settings: Pick<Settings, 'connections.connectTimeoutSeconds' | 'query.statementTimeoutSeconds'>;
  applicationName: string;
  readFile(path: string): Promise<string>;
  /** The egress gate's sockets (suite principles §3.2), for a connection over TCP: direct or to the tunnel's end. */
  socketFactory?: () => Socket;
  /** The egress gate's fetch (suite principles §3.2, WP 5.7), for a driver that speaks HTTP. */
  fetch?: ConnectParams['fetch'];
}

const TLS_FILES = {
  caFile: 'CA certificate',
  certFile: 'client certificate',
  keyFile: 'client key',
} as const;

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
    ...(input.fetch ? { fetch: input.fetch } : {}),
    ...(input.cloudToken ? { cloudToken: input.cloudToken } : {}),
  };
}
