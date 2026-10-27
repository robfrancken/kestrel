import type { BrowserHost } from '@suite/contracts';
import { isLoopback } from '@suite/egress';

// Review Phase 3 plan §3.1.4: how the review window's core side reads a host. Loopback is the proxy's to allow at the
// window's own origins; another host needs a gate rule; a link-local or metadata address is never allowed.

export const sameHost = (a: BrowserHost) => (b: BrowserHost) => a.host === b.host && a.port === b.port;

/** `localhost`, a `*.localhost` name, or a loopback address. */
export const isLoopbackHost = (host: string): boolean =>
  host === 'localhost' || host.endsWith('.localhost') || isLoopback(host.replace(/^\[|\]$/g, ''));

/** A host as Chromium writes it: lowercase, an IP literal in its canonical form (`0x7f.1` is 127.0.0.1); null for none. */
export const canonicalHost = (host: string): string | null => URL.parse(`http://${host}/`)?.hostname || null;

/**
 * What no window may ever reach, whatever the tester allows (#342's note for PR 8): link-local addresses (169.254/16,
 * fe80::/10), cloud metadata addresses (169.254.169.254, fd00:ec2::254, 100.100.100.200) and unspecified ones (0/8,
 * ::), judged on the canonical literal (canonicalHost), an IPv4-mapped IPv6 address as its IPv4 one. A name is the proxy's
 * to judge once it resolves it.
 */
export function neverAllowed(canonical: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(canonical);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || (a === 169 && b === 254) || canonical === '100.100.100.200';
  }
  if (!canonical.startsWith('[')) return false;
  const v6 = canonical.slice(1, -1);
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
  if (mapped) {
    const [hi, lo] = [parseInt(mapped[1]!, 16), parseInt(mapped[2]!, 16)];
    return neverAllowed(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  return v6 === '::' || /^fe[89ab][0-9a-f]:/.test(v6) || v6 === 'fd00:ec2::254';
}

/** A URL's host and port, its port defaulting to the scheme's. */
export function hostOf(url: URL): BrowserHost {
  return {
    host: url.hostname.toLowerCase(),
    port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
  };
}
