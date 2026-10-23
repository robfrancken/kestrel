import {
  FIREWALL_ACTIONS,
  FIREWALL_PROTOCOLS,
  FIREWALL_RULES_MAX,
  isCidr,
  suiteError,
  type FirewallRule,
} from '@suite/contracts';

import { familyOf, sameFrom, sameTuple, type IpFamily } from '../guard';
import { checked, unsafeValue } from '../templates';

// ufw's rules as FirewallRules, and back (deploy Phase 2 plan §3.5, §4.2): pure; areas/firewall.ts reads the files and
// plans. ufw keeps one `### tuple ###` line per rule, IPv4 rules in user.rules and IPv6 rules in user6.rules (which it
// reads only with IPV6=yes); a rule from anywhere is a tuple in each. A rule FirewallRule can't hold parses as null, an
// app profile's included: ufw numbers a profile once however many tuples it has (review of #294). A desired list
// becomes, in each family, deletes of every rule after the run both lists start with, then the desired rules after
// that run as adds, in order, each for the families it needs. Each delete names its rule (`ufw delete <rule>`), so the
// change set shows what goes and no number can point at another rule.

/** A comment ufw takes as one argv word: no leading dash or space, which ufw's parser could misread. */
const COMMENT = /^(?:[A-Za-z0-9._][A-Za-z0-9 ._-]{0,63})?$/;
const ACTIONS: ReadonlySet<string> = new Set(FIREWALL_ACTIONS);
const PROTOCOLS: ReadonlySet<string> = new Set(FIREWALL_PROTOCOLS);

/** One family's rule: `from` 'any' is that whole family. */
type Entry = FirewallRule;

/** A comment as FirewallRule holds it: what ufw kept, with any other character as `_`. */
function commentOf(hex: string): string {
  if (!/^(?:[0-9a-f]{2})*$/i.test(hex)) return '';
  const text = Buffer.from(hex, 'hex')
    .toString('utf8')
    .replace(/[^A-Za-z0-9 ._-]/g, '_')
    .slice(0, 64);
  return /^[ -]/.test(text) ? `_${text.slice(1)}` : text;
}

/** The rules in one of ufw's files, in its order; null for one FirewallRule can't hold. */
export function parseTuples(text: string, family: IpFamily): (Entry | null)[] {
  const whole = family === 'ipv4' ? '0.0.0.0/0' : '::/0';
  return text.split('\n').flatMap((raw): (Entry | null)[] => {
    const line = raw.trimEnd();
    if (!line.startsWith('### tuple ### ')) return [];
    const fields = line.slice('### tuple ### '.length).split(' ');
    const comment = fields.at(-1)?.startsWith('comment=') ? commentOf(fields.pop()?.slice(8) ?? '') : '';
    // `<action> <proto> <dport> <dst> <sport> <src> <direction>`; nine fields name an app profile, never shown.
    if (fields.length !== 7) return [null];
    const [action = '', proto = '', dport = '', dst = '', sport = '', src = '', direction = ''] = fields;
    const ports = /^(\d{1,5})(?::(\d{1,5}))?$/.exec(dport);
    if (!ACTIONS.has(action) || !PROTOCOLS.has(proto) || !ports || dst !== whole || sport !== 'any')
      return [null];
    if (direction !== 'in') return [null];
    const port = Number(ports[1]);
    const toPort = ports[2] === undefined ? null : Number(ports[2]);
    if (
      port < 1 ||
      port > 65_535 ||
      (toPort !== null && (toPort < port || toPort > 65_535 || proto === 'any'))
    )
      return [null];
    const from = src === whole ? 'any' : isCidr(src) && familyOf(src).family === family ? src : null;
    if (from === null) return [null];
    return [
      { action: action as Entry['action'], proto: proto as Entry['proto'], port, toPort, from, comment },
    ];
  });
}

const sameEntry = (a: Entry, b: Entry): boolean =>
  a.action === b.action &&
  a.proto === b.proto &&
  a.port === b.port &&
  a.toPort === b.toPort &&
  a.comment === b.comment &&
  sameFrom(a.from, b.from);

export interface LiveRules {
  /** As one list, a rule from anywhere once: what the Server page shows and a request names. */
  rules: FirewallRule[];
  /** Where each of `rules` is in each family's list (null when it has no tuple there). */
  at: { v4: number | null; v6: number | null }[];
  v4: Entry[];
  v6: Entry[];
}

/**
 * ufw's two lists as one, keeping each family's order: a rule from anywhere in both is one rule, one whose other half
 * is gone is that family's only (`0.0.0.0/0`, `::/0`). Null when a rule can't be shown, or the two lists hold the same
 * rules in different orders.
 */
export function liveRules(files: { v4: string; v6: string }, ipv6: boolean): LiveRules | null {
  const parsed4 = parseTuples(files.v4, 'ipv4');
  // ufw reads user6.rules only with IPV6=yes: whatever an earlier setting left there isn't a rule.
  const parsed6 = ipv6 ? parseTuples(files.v6, 'ipv6') : [];
  const v4 = parsed4.filter((entry) => entry !== null);
  const v6 = parsed6.filter((entry) => entry !== null);
  if (v4.length !== parsed4.length || v6.length !== parsed6.length) return null;
  const rules: FirewallRule[] = [];
  const at: LiveRules['at'] = [];
  const twinIn = (list: readonly Entry[], from: number, entry: Entry) =>
    list.slice(from).some((other) => other.from === 'any' && sameEntry(other, entry));
  let i = 0;
  let j = 0;
  while (i < v4.length || j < v6.length) {
    const a = v4[i];
    const b = v6[j];
    if (a !== undefined && a.from !== 'any') {
      rules.push(a);
      at.push({ v4: i++, v6: null });
    } else if (b !== undefined && b.from !== 'any') {
      rules.push(b);
      at.push({ v4: null, v6: j++ });
    } else if (a !== undefined && b !== undefined && sameEntry(a, b)) {
      rules.push(a);
      at.push({ v4: i++, v6: j++ });
    } else if (a !== undefined && !twinIn(v6, j, a)) {
      rules.push({ ...a, from: ipv6 ? '0.0.0.0/0' : 'any' });
      at.push({ v4: i++, v6: null });
    } else if (b !== undefined && !twinIn(v4, i, b)) {
      rules.push({ ...b, from: '::/0' });
      at.push({ v4: null, v6: j++ });
    } else return null;
  }
  return rules.length > FIREWALL_RULES_MAX ? null : { rules, at, v4, v6 };
}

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
