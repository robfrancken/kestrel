import { suiteError, type DeployFirewallLockoutData, type FirewallRule } from '@suite/contracts';

import {
  familyOf,
  holds,
  networkOf,
  sameFrom,
  type GuardClient,
  type IpFamily,
} from '#core/servers/addresses';

// The firewall's lockout guard (deploy Phase 2 plan §3.5, DEPLOY-28): pure. A firewall change set is planned only when
// the rules it leaves let this machine's SSH session through: tcp from the client address the Server sees in
// $SSH_CONNECTION (this machine, or the last jump host) to the port sshd answered on. It walks the rules in ufw's order,
// first match wins, `limit` allows, and a connection no rule matches meets ufw's default incoming policy: deny, whatever
// the Server's own default is. Addresses are matched as bits under the rule's prefix (node:net's BlockList would open
// nothing, but suite/no-raw-network keeps it in @suite/egress), and only against rules of their own family: ufw keeps
// IPv4 and IPv6 rules apart. The change-set engine runs it when it plans and again when it applies, against a fresh
// $SSH_CONNECTION read (areas/firewall.ts).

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
