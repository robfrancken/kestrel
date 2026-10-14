import { brand } from '@suite/brand';
import {
  suiteError,
  type EgressDeniedData,
  type EgressPurpose,
  type SuiteErrorException,
} from '@suite/contracts';

// EGRESS_DENIED (suite principles §3.2). It names host and port only, never a URL, path or credential.

/** host:port, with an IPv6 host in brackets. */
export const hostPort = (host: string, port: number): string =>
  host.includes(':') ? `[${host}]:${port}` : `${host}:${port}`;

export function egressDenied(
  target: { host: string; port: number },
  purpose: EgressPurpose,
): SuiteErrorException {
  const data: EgressDeniedData = {
    host: target.host,
    port: target.port,
    applet: purpose.applet,
    reason: purpose.reason,
  };
  // Concatenated, not withBrand(): a host is never a template.
  return suiteError(
    'EGRESS_DENIED',
    `${brand.name} blocked a connection to ${hostPort(target.host, target.port)} that nothing you configured needs`,
    { retryable: false, hint: `Settings → Network shows what ${brand.name} connects to`, data: { ...data } },
  );
}
