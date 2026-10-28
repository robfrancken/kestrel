import { suiteError } from '@suite/contracts';
import type { ConnectParams } from '@suite/driver-api';
import type { ConnectionOptions } from 'tedious';

// TLS modes as tedious options (WP 5.3 plan §2.4). Unencrypted TDS sends the password readable (LOGIN7 only
// obfuscates it), so `disable` goes only to this computer, which an SSH tunnel's local end is.

type TlsOptions = Pick<
  ConnectionOptions,
  'encrypt' | 'trustServerCertificate' | 'serverName' | 'cryptoCredentialsDetails'
>;

/** `localhost`, 127.0.0.0/8 and ::1: where a server on this computer, or a tunnel, is reached. */
const isLoopback = (host: string): boolean =>
  /^localhost$/i.test(host) || /^127(?:\.\d{1,3}){3}$/.test(host) || host === '::1';

const truthy = (value: string | undefined): boolean => /^(1|true|yes|on)$/i.test(value ?? '');

export function tlsOptions(params: ConnectParams, host: string): TlsOptions {
  const { ssl } = params;
  if (ssl.cert || ssl.key)
    throw suiteError(
      'UNSUPPORTED',
      "SQL Server doesn't sign in with client certificates. Remove the certificate and key files.",
    );
  const verify = ssl.mode === 'verify-ca' || ssl.mode === 'verify-full';
  const strict = truthy(params.options['strictEncryption']);
  if (strict && !verify)
    throw suiteError(
      'INVALID_INPUT',
      'Strict encryption checks the certificate: choose verify-ca or verify-full.',
    );
  if (ssl.mode === 'disable') {
    if (!isLoopback(host))
      throw suiteError(
        'INVALID_INPUT',
        "Unencrypted SQL Server connections send the password readable, so they're only for a server on this " +
          'computer or inside an SSH tunnel. Choose a TLS mode.',
      );
    return { encrypt: false };
  }
  // `prefer` is `require`: unlike libpq's, it never falls back to plain text.
  if (!verify) return { encrypt: true, trustServerCertificate: true };
  // tedious always checks the host name, so verify-ca behaves as verify-full. Without a CA file, Node's own store.
  return {
    encrypt: strict ? 'strict' : true,
    trustServerCertificate: false,
    serverName: ssl.servername ?? host,
    cryptoCredentialsDetails: { minVersion: 'TLSv1.2', ...(ssl.ca ? { ca: ssl.ca } : {}) },
  };
}
