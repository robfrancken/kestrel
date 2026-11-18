import { isIP } from 'node:net';

import { isCidr } from '@suite/contracts';

// Addresses as a Server's SSH session and ufw's rules write them (moved from deploy's firewall guard, monitor applet
// design §7, WP 16.13): `$SSH_CONNECTION`, a rule's `from`, and whether two networks are the same. Pure. Addresses are
// matched as bits under the rule's prefix (node:net's BlockList would open nothing, but suite/no-raw-network keeps it
// in @suite/egress), and only within their own family.

export type IpFamily = 'ipv4' | 'ipv6';

/** Where this machine's SSH session reaches the Server from: the client address and the server port. */
export interface GuardClient {
  address: string;
  family: IpFamily;
  port: number;
}

/** A rule's `from` as a network; null for 'any'. */
export interface Network {
  family: IpFamily;
  base: string;
  prefix: number;
}

const MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** An address with its family: an IPv4-mapped IPv6 address is the IPv4 one (netfilter sees an IPv4 packet). */
function addressOf(value: string): { address: string; family: IpFamily } | null {
  const bare = value.replace(/%[A-Za-z0-9_.-]+$/, '');
  const address = MAPPED.exec(bare)?.[1] ?? bare;
  const family = isIP(address);
  return family === 0 ? null : { address, family: family === 4 ? 'ipv4' : 'ipv6' };
}

/** `$SSH_CONNECTION` (`<client address> <client port> <server address> <server port>`); null when it isn't one. */
export function parseSshConnection(value: string): GuardClient | null {
  const fields = value.trim().split(/\s+/);
  if (fields.length !== 4) return null;
  const client = addressOf(fields[0] ?? '');
  const port = fields[3] ?? '';
  if (client === null || !/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) return null;
  return { ...client, port: Number(port) };
}

export function networkOf(from: string): Network | null {
  if (from === 'any' || !isCidr(from)) return null;
  const [base = '', prefix] = from.split('/');
  const family: IpFamily = isIP(base) === 4 ? 'ipv4' : 'ipv6';
  return { family, base, prefix: prefix === undefined ? (family === 'ipv4' ? 32 : 128) : Number(prefix) };
}

/** An address isIP accepts, as its bits: 32 for IPv4, 128 for IPv6 (with `::` and a trailing dotted quad). */
function bitsOf(address: string, family: IpFamily): bigint {
  if (family === 'ipv4') return address.split('.').reduce((n, part) => (n << 8n) | BigInt(Number(part)), 0n);
  let text = address;
  if (text.includes('.')) {
    const at = text.lastIndexOf(':');
    const quad = bitsOf(text.slice(at + 1), 'ipv4');
    text = `${text.slice(0, at + 1)}${(quad >> 16n).toString(16)}:${(quad & 0xffffn).toString(16)}`;
  }
  const [head = '', tail] = text.split('::');
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const start = groups(head);
  const end = tail === undefined ? [] : groups(tail);
  const all =
    tail === undefined
      ? start
      : [...start, ...Array<string>(8 - start.length - end.length).fill('0'), ...end];
  return all.reduce((n, group) => (n << 16n) | BigInt(Number.parseInt(group, 16)), 0n);
}

export function holds(network: Network, address: string, family: IpFamily): boolean {
  if (network.family !== family) return false;
  const width = family === 'ipv4' ? 32 : 128;
  const mask = ((1n << BigInt(network.prefix)) - 1n) << BigInt(width - network.prefix);
  return (bitsOf(address, family) & mask) === (bitsOf(network.base, family) & mask);
}

/** The family a `from` belongs to, and whether it is all of it ('any' is both families). */
export function familyOf(from: string): { family: IpFamily | 'any'; whole: boolean } {
  const network = networkOf(from);
  if (network === null) return { family: 'any', whole: true };
  return { family: network.family, whole: network.prefix === 0 };
}

/** Whether two `from`s are the same network, however each is written (`10.0.0.1/8` is `10.0.0.0/8`). */
export function sameFrom(a: string, b: string): boolean {
  if (a === 'any' || b === 'any') return a === b;
  const x = networkOf(a);
  const y = networkOf(b);
  return (
    x !== null &&
    y !== null &&
    x.family === y.family &&
    x.prefix === y.prefix &&
    holds(x, y.base, y.family) &&
    holds(y, x.base, x.family)
  );
}
