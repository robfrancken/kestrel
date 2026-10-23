import { isIP } from 'node:net';

import { isCidr, suiteError, type DeployFirewallLockoutData, type FirewallRule } from '@suite/contracts';

// The firewall's lockout guard (deploy Phase 2 plan §3.5, DEPLOY-28): pure. A firewall change set is planned only when
// the rules it leaves let this machine's SSH session through: tcp from the client address the Server sees in
// $SSH_CONNECTION (this machine, or the last jump host) to the port sshd answered on. It walks the rules in ufw's order,
// first match wins, `limit` allows, and a connection no rule matches meets ufw's default incoming policy: deny, whatever
// the Server's own default is. Addresses are matched as bits under the rule's prefix (node:net's BlockList would open
// nothing, but suite/no-raw-network keeps it in @suite/egress), and only against rules of their own family: ufw keeps
// IPv4 and IPv6 rules apart. The change-set engine runs it when it plans and again when it applies, against a fresh
// $SSH_CONNECTION read (areas/firewall.ts).

export type IpFamily = 'ipv4' | 'ipv6';

/** Where this machine's SSH session reaches the Server from: the client address and the server port. */
export interface GuardClient {
  address: string;
  family: IpFamily;
  port: number;
}

/** A rule's `from` as a network; null for 'any'. */
interface Network {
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

function networkOf(from: string): Network | null {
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

function holds(network: Network, address: string, family: IpFamily): boolean {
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

/** Whether `from` is all of `family`: 'any', or a /0 of that family. */
const wholeOf = (from: string, family: IpFamily): boolean => {
  const of = familyOf(from);
  return of.whole && (of.family === 'any' || of.family === family);
};

/**
 * Whether two rules are one tuple to ufw in `family` (protocol, ports and source), whatever their action or comment:
 * ufw keeps one rule per tuple, and adding the second updates the first in place ("Rule updated").
 */
export function sameTuple(a: FirewallRule, b: FirewallRule, family: IpFamily): boolean {
  if (a.proto !== b.proto || a.port !== b.port || a.toPort !== b.toPort) return false;
  const whole = wholeOf(a.from, family);
  return whole ? wholeOf(b.from, family) : !wholeOf(b.from, family) && sameFrom(a.from, b.from);
}

/** The rules ufw keeps for `family`, in its order: a repeated tuple keeps the first one's place and the last action. */
function familyRules(rules: readonly FirewallRule[], family: IpFamily): FirewallRule[] {
  const kept: FirewallRule[] = [];
  for (const rule of rules) {
    const of = familyOf(rule.from);
    if (of.family !== 'any' && of.family !== family) continue;
    const at = kept.findIndex((other) => sameTuple(other, rule, family));
    if (at === -1) kept.push(rule);
    else kept[at] = { ...(kept[at] as FirewallRule), action: rule.action };
  }
  return kept;
}

/** Whether `rule` covers tcp to `port`. */
const coversPort = (rule: FirewallRule, port: number): boolean =>
  (rule.proto === 'tcp' || rule.proto === 'any') && port >= rule.port && port <= (rule.toPort ?? rule.port);

/** Whether `from` holds `address`. */
function fromHolds(from: string, address: string, family: IpFamily): boolean {
  const network = networkOf(from);
  return network === null ? from === 'any' : holds(network, address, family);
}

/** Whether tcp to `port` is allowed from every address of `family`. */
function allowsAll(rules: readonly FirewallRule[], port: number, family: IpFamily): boolean {
  for (const rule of familyRules(rules, family)) {
    if (!coversPort(rule, port)) continue;
    if (wholeOf(rule.from, family)) return rule.action !== 'deny';
    // A deny for some sources leaves them out; an allow for some lets the rest fall through.
    if (rule.action === 'deny') return false;
  }
  return false;
}

/**
 * INVALID_INPUT `firewallLockout` (DeployFirewallLockoutData) unless `rules`, walked as ufw keeps them (familyRules),
 * let tcp from the client to its port through. `rules` null is a firewall that filters nothing (turned off), which passes. With ufw's
 * IPv6 off (`IPV6=no`), ufw drops all IPv6 but loopback, so an IPv6 client never passes. Answers whether SSH is allowed
 * only from some sources.
 */
export function checkGuard(
  rules: readonly FirewallRule[] | null,
  client: GuardClient,
  options: { ipv6: boolean },
): { sshRestricted: boolean } {
  if (rules === null) return { sshRestricted: false };
  const match =
    client.family === 'ipv6' && !options.ipv6
      ? undefined
      : familyRules(rules, client.family).find(
          (rule) => coversPort(rule, client.port) && fromHolds(rule.from, client.address, client.family),
        );
  if (match === undefined || match.action === 'deny')
    throw suiteError(
      'INVALID_INPUT',
      `These rules would block this machine’s SSH connection from ${client.address} to port ${client.port}`,
      {
        hint: `Allow tcp to port ${client.port} from ${client.address} (or from anywhere) before any rule that denies it.`,
        data: {
          reason: 'firewallLockout',
          address: client.address,
          port: client.port,
        } satisfies DeployFirewallLockoutData,
      },
    );
  const families: IpFamily[] = options.ipv6 ? ['ipv4', 'ipv6'] : ['ipv4'];
  return { sshRestricted: families.some((family) => !allowsAll(rules, client.port, family)) };
}
