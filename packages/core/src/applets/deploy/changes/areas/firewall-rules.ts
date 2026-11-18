import { FIREWALL_RULES_MAX, isCidr, suiteError, type FirewallRule } from '@suite/contracts';

import { familyOf, type IpFamily } from '#core/servers/addresses';
import { ACTIONS, PROTOCOLS, sameEntry, type LiveRules } from '#core/servers/firewall-read';
import { sameTuple } from '../guard';
import { checked, unsafeValue } from '../templates';

// FirewallRules back into ufw argv (deploy Phase 2 plan §3.5, §4.2): pure. ufw's files are read and parsed into rules
// in shared core (servers/firewall-read.ts); areas/firewall.ts plans over that read. A desired list becomes, in each
// family, deletes of every rule after the run both lists start with, then the desired rules after that run as adds,
// in order, each for the families it needs. Each delete names its rule (`ufw delete <rule>`), so the change set shows
// what goes and no number can point at another rule.

/** A comment ufw takes as one argv word: no leading dash or space, which ufw's parser could misread. */
const COMMENT = /^(?:[A-Za-z0-9._][A-Za-z0-9 ._-]{0,63})?$/;
/** One family's rule: `from` 'any' is that whole family. */
type Entry = FirewallRule;

// ── Change sets ──────────────────────────────────────────────────────────────────────────────────────────────

/** Each family's rules of a desired list, with the index of the rule each came from. */
function entriesOf(rules: readonly FirewallRule[], family: IpFamily, ipv6: boolean) {
  if (family === 'ipv6' && !ipv6) return [];
  return rules.flatMap((rule, index) => {
    const of = familyOf(rule.from);
    if (of.family !== 'any' && of.family !== family) return [];
    return [{ index, entry: { ...rule, from: of.whole ? 'any' : rule.from } }];
  });
}

const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65_535;

/** The request's rules checked again as ufw argv takes them (§4.2), and against each other. */
export function checkRules(rules: readonly FirewallRule[], ipv6: boolean, serverName: string): void {
  if (rules.length > FIREWALL_RULES_MAX)
    throw suiteError('INVALID_INPUT', `At most ${FIREWALL_RULES_MAX} rules`);
  rules.forEach((rule, n) => {
    const field = (name: keyof FirewallRule) => `firewall.rules.${n}.${name}`;
    if (!ACTIONS.has(rule.action)) throw unsafeValue(field('action'));
    if (!PROTOCOLS.has(rule.proto)) throw unsafeValue(field('proto'));
    if (!isPort(rule.port)) throw unsafeValue(field('port'));
    if (rule.toPort !== null && (!isPort(rule.toPort) || rule.toPort < rule.port || rule.proto === 'any'))
      throw unsafeValue(field('toPort'));
    if (typeof rule.from !== 'string' || (rule.from !== 'any' && !isCidr(rule.from)))
      throw unsafeValue(field('from'));
    checked(field('comment'), rule.comment, COMMENT);
    if (!ipv6 && familyOf(rule.from).family === 'ipv6')
      throw suiteError(
        'INVALID_INPUT',
        `IPv6 is off in ufw on ${serverName} (IPV6=no in /etc/default/ufw): rule ${n + 1} can’t be added`,
      );
  });
  // ufw keeps one rule per tuple and updates it in place, whatever the action or comment (review of #294, B1).
  for (const family of ['ipv4', 'ipv6'] as const) {
    const entries = entriesOf(rules, family, ipv6);
    entries.forEach(({ index, entry }, k) => {
      const first = entries.slice(0, k).find((other) => sameTuple(other.entry, entry, family));
      if (first !== undefined)
        throw suiteError(
          'INVALID_INPUT',
          `Rule ${index + 1} repeats rule ${first.index + 1}: ufw keeps only one`,
        );
    });
  }
}

/** The rule in ufw's syntax, from `from`, without its comment (which ufw doesn't match on). */
const ruleWords = (rule: FirewallRule, from: string): string[] => [
  rule.action,
  ...(rule.proto === 'any' ? [] : ['proto', rule.proto]),
  'from',
  from,
  'to',
  'any',
  'port',
  rule.toPort === null ? String(rule.port) : `${rule.port}:${rule.toPort}`,
];

/** `from` for the families a rule from anywhere changes in: one of them only, when the other half stays. */
const fromFor = (rule: FirewallRule, in4: boolean, in6: boolean, ipv6: boolean): string =>
  rule.from === 'any' && ipv6 && in4 !== in6 ? (in4 ? '0.0.0.0/0' : '::/0') : rule.from;

/** The length of the run both lists start with. */
function sharedStart(live: readonly Entry[], wanted: readonly Entry[]): number {
  let n = 0;
  while (n < live.length && n < wanted.length && sameEntry(live[n] as Entry, wanted[n] as Entry)) n += 1;
  return n;
}

/** The ufw argv that turn the live lists into `desired`: deletes, each naming its rule, then adds in order. */
export function ruleCommands(live: LiveRules, desired: readonly FirewallRule[], ipv6: boolean): string[][] {
  const want4 = entriesOf(desired, 'ipv4', ipv6);
  const want6 = entriesOf(desired, 'ipv6', ipv6);
  const kept4 = sharedStart(
    live.v4,
    want4.map((w) => w.entry),
  );
  const kept6 = sharedStart(
    live.v6,
    want6.map((w) => w.entry),
  );
  const argv: string[][] = [];
  for (let k = live.rules.length - 1; k >= 0; k -= 1) {
    const rule = live.rules[k] as FirewallRule;
    const { v4, v6 } = live.at[k] ?? { v4: null, v6: null };
    const drop4 = v4 !== null && v4 >= kept4;
    const drop6 = v6 !== null && v6 >= kept6;
    if (drop4 || drop6)
      argv.push(['ufw', '--force', 'delete', ...ruleWords(rule, fromFor(rule, drop4, drop6, ipv6))]);
  }
  const add4 = new Set(want4.slice(kept4).map((w) => w.index));
  const add6 = new Set(want6.slice(kept6).map((w) => w.index));
  desired.forEach((rule, index) => {
    const in4 = add4.has(index);
    const in6 = add6.has(index);
    if (!in4 && !in6) return;
    // A rule from anywhere whose other half is kept is added for the missing family only.
    argv.push([
      'ufw',
      ...ruleWords(rule, fromFor(rule, in4, in6, ipv6)),
      ...(rule.comment === '' ? [] : ['comment', rule.comment]),
    ]);
  });
  return argv;
}
