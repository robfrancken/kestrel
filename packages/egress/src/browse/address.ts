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

/** The IPv4 address inside an IPv4-mapped or NAT64 IPv6 address (`::ffff:127.0.0.1`, `::ffff:7f00:1`), else null. */
function embeddedIpv4(address: string): string | null {
  const match = /^(?:::ffff:|64:ff9b::)(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/i.exec(
    address,
  );
  if (!match) return null;
  if (match[1] !== undefined) return net.isIPv4(match[1]) ? match[1] : null;
  const high = parseInt(match[2] ?? '0', 16);
  const low = parseInt(match[3] ?? '0', 16);
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join('.');
}

function inList(list: net.BlockList, address: string): boolean {
  const name = normalizeHost(address);
  const inner = embeddedIpv4(name);
  if (inner !== null) return list.check(inner, 'ipv4');
  const family = net.isIP(name);
  return family !== 0 && list.check(name, family === 4 ? 'ipv4' : 'ipv6');
}

/** An address the proxy never reaches, even by its literal. */
export const isNeverReached = (address: string): boolean => inList(NEVER, address);

/** An address a resolved name may not lead to: this machine, the LAN, or one never reached. */
export const isNonPublic = (address: string): boolean =>
  net.isIP(normalizeHost(address)) === 0 || isNeverReached(address) || inList(LOCAL, address);

/** A loopback host as written: `localhost`, a `*.localhost` name, 127.0.0.0/8, `::1` or an IPv4-mapped loopback. */
export function isLoopbackHost(host: string): boolean {
  const name = normalizeHost(host);
  if (name === 'localhost' || name.endsWith('.localhost')) return true;
  const inner = embeddedIpv4(name) ?? name;
  return (net.isIPv4(inner) && inner.startsWith('127.')) || inner === '::1';
}
