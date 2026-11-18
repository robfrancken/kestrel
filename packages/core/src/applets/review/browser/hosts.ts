import type { BrowserHost } from '@suite/contracts';
import { isLoopbackHost } from '@suite/egress';

// Review Phase 3 plan §3.1.4: how the review window's core side reads a host. Loopback is the proxy's to allow at the
// window's own origins; another host needs a gate rule; a link-local or metadata address is never allowed.

export const sameHost = (a: BrowserHost) => (b: BrowserHost) => a.host === b.host && a.port === b.port;

/**
 * `localhost`, a `*.localhost` or `*.test` name, or a loopback address however it is spelt: egress's rule, the one the
 * proxy and main's filter judge by (security review of #371).
 */
export { isLoopbackHost };

/** A host as Chromium writes it: lowercase, an IP literal in its canonical form (`0x7f.1` is 127.0.0.1); null for none. */
export const canonicalHost = (host: string): string | null => URL.parse(`http://${host}/`)?.hostname || null;

/** The eight 16-bit groups of an IPv6 address as the URL parser writes it (no brackets, no dotted part), or null. */
function groupsOf(v6: string): number[] | null {
  const [left = '', right, more] = v6.split('::');
  if (more !== undefined) return null;
  const parts = (text: string): number[] =>
    text === '' ? [] : text.split(':').map((group) => parseInt(group, 16));
  const head = parts(left);
  const tail = right === undefined ? [] : parts(right);
  const groups =
    right === undefined
      ? head
      : [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  return groups.length === 8 && groups.every((group) => group >= 0 && group <= 0xffff) ? groups : null;
}

const v4Of = (high: number, low: number): string => `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;

/**
 * The IPv4 address an IPv6 one carries, in the forms that reach it: IPv4-compatible `::a.b.c.d` (never `::0.0.0.x`,
 * which is `::` and `::1`), mapped `::ffff:a.b.c.d`, SIIT `::ffff:0:a.b.c.d`, NAT64 `64:ff9b::a.b.c.d` and
 * `64:ff9b:1::a.b.c.d`, and 6to4 `2002:aabb:ccdd::`; null for any other.
 */
function embeddedV4(groups: readonly number[]): string | null {
  const zero = (from: number, to: number): boolean => groups.slice(from, to).every((group) => group === 0);
  const [g0, g1, g2, , g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  if (zero(0, 5) && ((g5 === 0 && g6 !== 0) || g5 === 0xffff)) return v4Of(g6, g7);
  if (zero(0, 4) && g4 === 0xffff && g5 === 0) return v4Of(g6, g7);
  if (g0 === 0x64 && g1 === 0xff9b && (g2 === 0 || g2 === 1) && zero(3, 6)) return v4Of(g6, g7);
  if (g0 === 0x2002) return v4Of(g1, g2);
  return null;
}

/** fd00:ec2::254, the cloud metadata service's IPv6 address. */
const METADATA_V6 = [0xfd00, 0xec2, 0, 0, 0, 0, 0, 0x254];

/**
 * What no window may ever reach, whatever the tester allows (#342's note for PR 8): link-local addresses (169.254/16,
 * fe80::/10), cloud metadata addresses (169.254.169.254, fd00:ec2::254, 100.100.100.200) and unspecified ones (0/8,
 * ::), judged on the canonical literal (canonicalHost), and an IPv6 address that carries an IPv4 one as that one
 * (security review of #365). A literal that can't be read is refused; a name is the proxy's to judge once it resolves
 * it.
 */
export function neverAllowed(canonical: string): boolean {
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(canonical);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || (a === 169 && b === 254) || canonical === '100.100.100.200';
  }
  if (!canonical.startsWith('[')) return false;
  const groups = groupsOf(canonical.slice(1, -1));
  if (groups === null) return true;
  if (groups.every((group) => group === 0) || (groups[0]! & 0xffc0) === 0xfe80) return true;
  if (groups.every((group, i) => group === METADATA_V6[i])) return true;
  const carried = embeddedV4(groups);
  return carried !== null && neverAllowed(carried);
}

/** A URL's host and port, its port defaulting to the scheme's. */
export function hostOf(url: URL): BrowserHost {
  return {
    host: url.hostname.toLowerCase(),
    port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80),
  };
}
