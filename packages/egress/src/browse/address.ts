import net from 'node:net';

import { normalizeHost } from '../rules';

// Which addresses the review window's proxy reaches (review Phase 3 plan §3.1.4, review focus 2). A name the tester
// allowed must resolve only to public addresses, so it can't be rebound to this machine or the LAN; an IP literal may
// name a LAN host (a staging server), but never a link-local, unspecified, multicast or reserved one. Node built-ins.

/** Never reached, whatever names it: link-local (cloud metadata), unspecified, multicast, reserved, broadcast. */
const NEVER = new net.BlockList();
NEVER.addSubnet('0.0.0.0', 8, 'ipv4');
NEVER.addSubnet('169.254.0.0', 16, 'ipv4');
NEVER.addSubnet('224.0.0.0', 4, 'ipv4');
NEVER.addSubnet('240.0.0.0', 4, 'ipv4');
NEVER.addAddress('::', 'ipv6');
NEVER.addSubnet('fe80::', 10, 'ipv6');
NEVER.addSubnet('ff00::', 8, 'ipv6');
// Local-use NAT64 (RFC 8215): the IPv4 address it carries can sit anywhere, so none of it is reached.
NEVER.addSubnet('64:ff9b:1::', 48, 'ipv6');
// Cloud metadata services outside link-local: AWS's IPv6 one (in ULA) and Alibaba's (in CGNAT).
NEVER.addAddress('fd00:ec2::254', 'ipv6');
NEVER.addAddress('100.100.100.200', 'ipv4');

/** This machine and the networks around it: loopback, RFC 1918, CGNAT, the IETF block, benchmarking and ULA. */
const LOCAL = new net.BlockList();
LOCAL.addSubnet('127.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('10.0.0.0', 8, 'ipv4');
LOCAL.addSubnet('100.64.0.0', 10, 'ipv4');
LOCAL.addSubnet('172.16.0.0', 12, 'ipv4');
LOCAL.addSubnet('192.0.0.0', 24, 'ipv4');
LOCAL.addSubnet('192.168.0.0', 16, 'ipv4');
LOCAL.addSubnet('198.18.0.0', 15, 'ipv4');
LOCAL.addAddress('::1', 'ipv6');
LOCAL.addSubnet('fc00::', 7, 'ipv6');

/** A host as compared: lowercase, unbracketed, an IPv6 zone index dropped. */
const bare = (host: string): string => normalizeHost(host).replace(/%.*$/, '');

/** An IPv6 address's eight 16-bit groups; null for anything else. */
function ipv6Groups(address: string): number[] | null {
  if (!net.isIPv6(address)) return null;
  const hex = address.replace(
    /(\d+)\.(\d+)\.(\d+)\.(\d+)$/,
    (_all, a: string, b: string, c: string, d: string) =>
      [(Number(a) << 8) | Number(b), (Number(c) << 8) | Number(d)]
        .map((group) => group.toString(16))
        .join(':'),
  );
  const [head = '', tail] = hex.split('::');
  const groups = (part: string): number[] =>
    part === '' ? [] : part.split(':').map((group) => parseInt(group, 16));
  const before = groups(head);
  const after = tail === undefined ? [] : groups(tail);
  return [...before, ...new Array<number>(8 - before.length - after.length).fill(0), ...after];
}

/**
 * The IPv4 address an IPv6 one carries, which this host or a gateway reaches in its place: IPv4-compatible
 * (`::a.b.c.d`, and `::` as 0.0.0.0), IPv4-mapped (`::ffff:a.b.c.d`), IPv4-translated (`::ffff:0:a.b.c.d`), NAT64
 * (`64:ff9b::a.b.c.d`) and 6to4 (`2002:aabb:ccdd::`). Null for `::1` and any other address.
 */
/** `::1` however it is written (`0:0:0:0:0:0:0:1`, `::0.0.0.1`). */
function isIpv6Loopback(address: string): boolean {
  const g = ipv6Groups(address);
  return g !== null && g.slice(0, 7).every((group) => group === 0) && g[7] === 1;
}

function embeddedIpv4(address: string): string | null {
  const g = ipv6Groups(address);
  if (g === null || isIpv6Loopback(address)) return null;
  const zero = (from: number, to: number): boolean => g.slice(from, to).every((group) => group === 0);
  const ipv4 = (high = 0, low = 0): string => [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
  if (zero(0, 6) || (zero(0, 5) && g[5] === 0xffff) || (zero(0, 4) && g[4] === 0xffff && g[5] === 0))
    return ipv4(g[6], g[7]);
  if (g[0] === 0x64 && g[1] === 0xff9b && zero(2, 6)) return ipv4(g[6], g[7]);
  if (g[0] === 0x2002) return ipv4(g[1], g[2]);
  return null;
}

function inList(list: net.BlockList, address: string): boolean {
  const name = bare(address);
  const inner = embeddedIpv4(name);
  if (inner !== null) return list.check(inner, 'ipv4');
  const family = net.isIP(name);
  return family !== 0 && list.check(name, family === 4 ? 'ipv4' : 'ipv6');
}

/** An address the proxy never reaches, even by its literal. */
export const isNeverReached = (address: string): boolean => inList(NEVER, address);

/** An address a resolved name may not lead to: this machine, the LAN, or one never reached. */
export const isNonPublic = (address: string): boolean =>
  net.isIP(bare(address)) === 0 || isNeverReached(address) || inList(LOCAL, address);

/**
 * A host this machine serves, as written: `localhost`, a `*.localhost` name, a `*.test` name (the sites router's, which
 * its DNS responder answers with 127.0.0.1), 127.0.0.0/8, `::1` however it is spelt, or an address carrying a loopback
 * IPv4 one.
 */
export function isLoopbackHost(host: string): boolean {
  const name = bare(host);
  if (name === 'localhost' || name.endsWith('.localhost') || name.endsWith('.test')) return true;
  if (isIpv6Loopback(name)) return true;
  const inner = embeddedIpv4(name) ?? name;
  return net.isIPv4(inner) && inner.startsWith('127.');
}

/**
 * Where a loopback host is dialled: a name at 127.0.0.1, as the gate's fetch pins `localhost` (never resolved, so a
 * `.test` name can't be pointed elsewhere); an address carrying an IPv4 one at that one.
 */
export function loopbackAddress(host: string): string {
  const name = bare(host);
  return net.isIP(name) === 0 ? '127.0.0.1' : (embeddedIpv4(name) ?? name);
}

/** How a host and a port are compared: `host|port`, the host as `bare` writes it. */
export const originKey = (host: string, port: number): string => `${bare(host)}|${port}`;

/**
 * Whether a host and a port are among `origins`, refused whatever a window lists (the app's dev server). A loopback
 * origin is refused at every loopback name and address at its port, which all reach the same server.
 */
export function originRefuser(
  origins: readonly { host: string; port: number }[],
): (host: string, port: number) => boolean {
  const keys = new Set(origins.map(({ host, port }) => originKey(host, port)));
  const loopbackPorts = new Set(origins.filter(({ host }) => isLoopbackHost(host)).map(({ port }) => port));
  return (host, port) => (isLoopbackHost(host) ? loopbackPorts.has(port) : keys.has(originKey(host, port)));
}
