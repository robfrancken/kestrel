import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import type { ConnectionConfiguration, ConnectionOptions } from 'tedious';

import { makeConnector } from './connector';
import { sqlserverError } from './errors';
import { serverInfoOf, SERVER_FACTS_SQL } from './server-info';
import { SqlserverSession } from './session';
import { openTds, rowsOf, type TdsPort } from './tds-port';
import { tlsOptions } from './tls';
import { DEFAULT_PORT } from './url';

// `connect` (WP 5.3 plan §2.5): one tedious connection per session, a SQL login, the TLS modes of §2.4, every socket
// from the egress gate, then the server facts.

/** tedious's settings for a connection, pure: everything it refuses, it refuses before any socket opens. */
export function connectionConfig(params: ConnectParams): ConnectionConfiguration {
  const host = params.host ?? 'localhost';
  // tedious would ask SQL Server Browser for the port over UDP, which the egress gate can't check.
  if (host.includes('\\'))
    throw suiteError(
      'INVALID_INPUT',
      "Named instances are reached by their port. Enter the instance's port; SQL Server Configuration Manager shows it.",
    );
  // tedious would send the backslash as part of a SQL login's name.
  if (params.user?.includes('\\'))
    throw suiteError('UNSUPPORTED', "Windows logins aren't supported yet: use a SQL Server login.");
  const options: ConnectionOptions = {
    port: params.port ?? DEFAULT_PORT,
    appName: params.applicationName,
    // tedious sends this computer's host name otherwise, which the server shows in its sessions list.
    workstationId: params.applicationName,
    connectTimeout: params.connectTimeoutMs,
    // The statement timeout is the session's own timer (session.ts): tedious's stops at the first packet.
    requestTimeout: 0,
    cancelTimeout: 5000,
    // The core reconnects; tedious's retries would hide the first failure.
    maxRetriesOnTransientErrors: 0,
    useUTC: true,
    lowerCaseGuids: false,
    abortTransactionOnError: false,
    rowCollectionOnRequestCompletion: false,
    rowCollectionOnDone: false,
    useColumnNames: false,
    camelCaseColumns: false,
    ...tlsOptions(params, host),
  };
  if (params.database) options.database = params.database;
  const { socketFactory } = params;
  // Unset for external tools: tedious opens its own socket, as pg and mysql2 do.
  if (socketFactory)
    options.connector = makeConnector(socketFactory) as unknown as ConnectionOptions['connector'];
  return {
    server: host,
    authentication: {
      type: 'default',
      options: { userName: params.user ?? '', password: params.password ?? '' },
    },
    options,
  };
}

/**
 * The server facts after login (server-info.ts), under the connect's signal and its deadline: when either stops the
 * wait, the connection closes and the call rejects CANCELLED or CONNECTION_TIMEOUT.
 */
export function readServerFacts(port: TdsPort, signal: AbortSignal, timeoutMs: number): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const settle = (error: Error) => {
      cleanup();
      void port.close().catch(() => undefined);
      reject(error);
    };
    const onAbort = () => settle(suiteError('CANCELLED', 'Connecting was cancelled.'));
    const timer = setTimeout(
      () => settle(suiteError('CONNECTION_TIMEOUT', "The server didn't answer in time after signing in.")),
      timeoutMs,
    );
    const cleanup = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    rowsOf(port, SERVER_FACTS_SQL).then(
      ([facts = []]) => {
        cleanup();
        resolve(facts);
      },
      (error: unknown) => {
        cleanup();
        reject(error instanceof Error ? error : new Error(String(error)));
      },
    );
  });
}

export async function connectSqlserver(
  params: ConnectParams,
  signal: AbortSignal,
): Promise<SqlserverSession> {
  const context = { sql: null, password: params.password };
  const config = connectionConfig(params);
  let port: TdsPort;
  try {
    port = await openTds(config, signal);
  } catch (error) {
    throw sqlserverError(error, context);
  }
  try {
    const [productVersion, engineEdition, spid] = await readServerFacts(
      port,
      signal,
      params.connectTimeoutMs,
    );
    const server = serverInfoOf({
      productVersion: typeof productVersion === 'string' ? productVersion : '',
      engineEdition: Number(engineEdition),
    });
    if (signal.aborted) throw suiteError('CANCELLED', 'Connecting was cancelled.');
    return new SqlserverSession(port, server, String(Number(spid)), {
      readOnly: params.readOnly,
      statementTimeoutMs: params.statementTimeoutMs,
      password: params.password,
    });
  } catch (error) {
    await port.close().catch(() => undefined);
    throw sqlserverError(error, context);
  }
}
