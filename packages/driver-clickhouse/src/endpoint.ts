import { isIP } from 'node:net';

import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';

// Where a ClickHouse connection's requests go (WP 5.5 plan §2.3, §2.4): one base URL, built from the host, the port
// and the TLS mode, never taken from the user as a URL, so no path, query or credentials reach it. HTTPS is always
// verified against the certificate authorities Node ships, whatever the mode. Plain HTTP goes only to this computer:
// with `disable`, directly or through an SSH tunnel's local end, or with `prefer` to a loopback host connected directly,
// where a local server listens on 8123 without TLS. `prefer` never sends plain HTTP through a tunnel: the form
// defaults to it, and the password would leave the bastion unencrypted without the user choosing that.

export interface Endpoint {
  baseUrl: URL;
  secure: boolean;
}

const NOT_A_HOST = /[/\\@?#%\s]/;
export const HTTPS_PORT = 8443;
export const HTTP_PORT = 8123;

const invalid = (message: string, hint?: string) =>
  suiteError('INVALID_INPUT', message, hint === undefined ? {} : { hint });

/** This computer, as the host is written: never resolved. */
export function isLoopback(host: string): boolean {
  const name = host.toLowerCase();
  if (name === 'localhost') return true;
  if (isIP(name) === 4) return name.startsWith('127.');
  return name === '::1';
}

const bare = (host: string | null): string => (host ?? '').trim().replace(/^\[(.*)\]$/, '$1');

/** Through an SSH tunnel: the core rewrote `host` to the tunnel's end and kept the server's name for TLS. */
const throughTunnel = (params: ConnectParams): boolean =>
  params.ssl.servername !== null && bare(params.ssl.servername) !== bare(params.host);

/**
 * Whether a failed connect may be a tunnel to the server's HTTPS port (§2.4): plain HTTP to a loopback host with a port
 * given. The core keeps no server name for TLS mode `disable`, so a tunnel's end can't be told from a local server
 * on a port the user typed; the hint is worded for either.
 */
export function mayBeTunnelled(params: ConnectParams): boolean {
  return params.ssl.mode === 'disable' && isLoopback(bare(params.host)) && params.port !== null;
}

function isSecure(params: ConnectParams, host: string): boolean {
  const { mode } = params.ssl;
  if (mode === 'disable') {
    if (!isLoopback(host))
      throw invalid(
        'Plain HTTP to ClickHouse is only for a server on this computer or inside an SSH tunnel.',
        'Choose a TLS mode to use HTTPS.',
      );
    return false;
  }
  // The certificate names the server, which the tunnel's end can't be checked against.
  if (throughTunnel(params))
    throw suiteError('UNSUPPORTED', 'ClickHouse over HTTPS can’t go through an SSH tunnel yet.', {
      hint: 'Use TLS mode “disable” to send plain HTTP inside the tunnel, or connect directly.',
    });
  return !(mode === 'prefer' && isLoopback(host));
}

export function endpointOf(params: ConnectParams): Endpoint {
  const host = bare(params.host);
  if (host === '' || NOT_A_HOST.test(host))
    throw invalid('Enter the server’s host name only, without a scheme, a path or a user name.');
  const { ca, cert, key } = params.ssl;
  if (ca !== null || cert !== null || key !== null)
    throw suiteError(
      'UNSUPPORTED',
      'ClickHouse connections trust the certificate authorities Node ships. CA and client-certificate files aren’t supported yet.',
    );
  const secure = isSecure(params, host);
  const port = params.port ?? (secure ? HTTPS_PORT : HTTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw invalid('The port must be between 1 and 65535.');
  const written = host.includes(':') ? `[${host}]` : host;
  let baseUrl: URL;
  try {
    baseUrl = new URL(`${secure ? 'https' : 'http'}://${written}:${port}/`);
  } catch {
    throw invalid('That is not a host name.');
  }
  return { baseUrl, secure };
}
