import { isIP } from 'node:net';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

// Where a libSQL connection's requests go (WP 5.7 plan §2.3): one base URL, built from the host, the port and the TLS
// mode, never taken from the user as a URL, so no path, query or credentials can reach it. HTTPS is verified; plain
// HTTP goes only to this computer or, through an SSH tunnel, to the tunnel's local end.

export interface Endpoint {
  baseUrl: URL;
  /** A self-hosted server's database, sent as `x-namespace-bin`; null for Turso and a server without namespaces. */
  namespace: string | null;
}

const NOT_A_HOST = /[/\\@?#%\s]/;
const NAMESPACE = /^[A-Za-z0-9_-]{1,128}$/;

const invalid = (message: string, hint?: string) =>
  suiteError('INVALID_INPUT', message, hint === undefined ? {} : { hint });

/** This computer, as the host is written: never resolved. */
function isLoopback(host: string): boolean {
  const name = host.toLowerCase();
  if (name === 'localhost') return true;
  if (isIP(name) === 4) return name.startsWith('127.');
  return name === '::1';
}

export function endpointOf(params: ConnectParams): Endpoint {
  const host = (params.host ?? '').trim().replace(/^\[(.*)\]$/, '$1');
  if (host === '' || NOT_A_HOST.test(host))
    throw invalid('Enter the server’s host name only, without a scheme, a path or a user name.');
  const { ssl } = params;
  if (ssl.ca !== null || ssl.cert !== null || ssl.key !== null)
    throw suiteError(
      'UNSUPPORTED',
      'libSQL connections trust the certificate authorities Node ships. CA and client-certificate files aren’t supported yet.',
    );
  const secure = ssl.mode !== 'disable';
  // Through an SSH tunnel `host` is the tunnel's local end and `servername` the server: its certificate names the
  // server, which the tunnel's address can't be checked against.
  if (secure && ssl.servername !== null && ssl.servername !== params.host)
    throw suiteError('UNSUPPORTED', 'libSQL over HTTPS can’t go through an SSH tunnel yet.', {
      hint: 'Use TLS mode “disable” to send plain HTTP inside the tunnel, or connect directly.',
    });
  if (!secure && !isLoopback(host))
    throw invalid(
      'libSQL over plain HTTP is only for a server on this computer or inside an SSH tunnel.',
      'Choose a TLS mode to use HTTPS.',
    );
  const port = params.port ?? (secure ? 443 : null);
  if (port === null)
    throw invalid('Plain HTTP needs a port: a libSQL server listens on 8080 unless told otherwise.');
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw invalid('The port must be between 1 and 65535.');
  const written = host.includes(':') ? `[${host}]` : host;
  let baseUrl: URL;
  try {
    baseUrl = new URL(`${secure ? 'https' : 'http'}://${written}:${port}/`);
  } catch {
    throw invalid('That is not a host name.');
  }
  const namespace = params.database === null || params.database === '' ? null : params.database;
  if (namespace !== null && !NAMESPACE.test(namespace))
    throw invalid('A namespace is letters, digits, “_” and “-”, at most 128 of them.');
  return { baseUrl, namespace };
}
