import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

import {
  FIREWALL_ACTIONS,
  FIREWALL_PROTOCOLS,
  FIREWALL_RULES_MAX,
  isCidr,
  suiteError,
  type FirewallRule,
  type ServerFirewall,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { shellQuote } from '#core/util/shell-quote';
import { familyOf, parseSshConnection, sameFrom, type GuardClient, type IpFamily } from './addresses';
import { unquote } from './probe';
import { framedLines } from './frame';
import { bashCommand, newMarker, refuseCut } from './remote';
import { MONITOR_READ, rootFunction, type RootReads } from './root-reads';

// ufw as a Server has it, read-only (moved from deploy's firewall area, monitor applet design §7, WP 16.13): its
// switch, IPv6 setting, default incoming policy and rule files, read as root from ufw's own files, and the rules in
// them as FirewallRules. A rule FirewallRule can't hold (every port, several ports, an interface, an outgoing or
// routed rule, `reject`, logging, an app profile: ufw numbers a profile once however many tuples it has, review of
// #294) parses as null, so the rules show as null rather than in part. ufw keeps one
// `### tuple ###` line per rule, IPv4 rules in user.rules and IPv6 rules in user6.rules (which it reads only with
// IPV6=yes); a rule from anywhere is a tuple in each. deploy's firewall area plans changes over this read; the audit
// and {applet.monitor}'s hardening checks judge it.

/** The read script's first line, so tests can tell it apart. */
export const FIREWALL_READ_HEADER = '# firewall (read-only)';
export const RULES_MAX_BYTES = 1024 * 1024;
const POLICIES: Record<string, ServerFirewall['defaultIncoming']> = {
  DROP: 'deny',
  ACCEPT: 'allow',
  REJECT: 'reject',
};

export const ACTIONS: ReadonlySet<string> = new Set(FIREWALL_ACTIONS);
export const PROTOCOLS: ReadonlySet<string> = new Set(FIREWALL_PROTOCOLS);

/** One family's rule: `from` 'any' is that whole family. */
type Entry = FirewallRule;

interface RulesFile {
  text: string;
  /** SHA-256 of its bytes: what the job checks before it deletes anything by number. */
  hash: string;
}

export interface FirewallRead {
  client: GuardClient | null;
  /** ufw's own switch, ENABLED in /etc/ufw/ufw.conf, which `ufw enable` and `ufw disable` write. */
  active: boolean;
  /** IPV6=yes in /etc/default/ufw: ufw filters IPv6 too, and a rule from anywhere is two tuples. */
  ipv6: boolean;
  defaultIncoming: ServerFirewall['defaultIncoming'];
  v4: RulesFile | null;
  v6: RulesFile | null;
}

/** The read-only script: values from ufw's files and the session's $SSH_CONNECTION, framed with `marker`. */
export function firewallReadScript(marker: string, root: RootReads): string {
  return [
    FIREWALL_READ_HEADER,
    `K=${shellQuote(marker)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    // One line of a value, cut on the server, with no control character that could frame a line of its own.
    `line() { head -c 512 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    rootFunction(root, 'kept'),
    `say ssh "$(printf '%s' "\${SSH_CONNECTION:-}" | line)"`,
    `say enabled "$(sed -n 's/^ENABLED=//p' /etc/ufw/ufw.conf 2>/dev/null | line)"`,
    `say ipv6 "$(sed -n 's/^IPV6=//p' /etc/default/ufw 2>/dev/null | line)"`,
    `say input "$(sed -n 's/^DEFAULT_INPUT_POLICY=//p' /etc/default/ufw 2>/dev/null | line)"`,
    // The monitor login's read helper prints ufw's two files as `rules <file> file <base64>` or `rules <file> absent`.
    root === 'helper'
      ? `while IFS=$'\\t' read -r k f w d; do [ "$k" = rules ] || continue; case "$f" in user.rules|user6.rules) ;; *) continue ;; esac; ` +
        `if [ "$w" = file ]; then say rules "$f" file "$d"; else say rules "$f" absent; fi; ` +
        `done < <(sudo -n -- ${shellQuote(MONITOR_READ.helper)} firewall </dev/null 2>/dev/null)`
      : `for f in user.rules user6.rules; do if r test -f "/etc/ufw/$f"; then ` +
        `say rules "$f" file "$(r head -c ${RULES_MAX_BYTES + 1} -- "/etc/ufw/$f" | base64 | tr -d '\\n')"; ` +
        `else say rules "$f" absent; fi; done`,
    'true',
  ].join('\n');
}

export function parseFirewallRead(output: string, marker: string): FirewallRead {
  const read: FirewallRead = {
    client: null,
    active: false,
    ipv6: false,
    defaultIncoming: 'deny',
    v4: null,
    v6: null,
  };
  const seen = new Set<string>();
  for (const [key = '', first = '', kind = '', data = ''] of framedLines(output, marker)) {
    const id = key === 'rules' ? `${key}.${first}` : key;
    if (seen.has(id)) continue;
    seen.add(id);
    const value = unquote(first);
    if (key === 'ssh') read.client = parseSshConnection(first);
    else if (key === 'enabled') read.active = value === 'yes';
    // ufw filters IPv6 only with IPV6=yes; without it, it drops all IPv6 but loopback.
    else if (key === 'ipv6') read.ipv6 = value === 'yes';
    else if (key === 'input') read.defaultIncoming = POLICIES[value] ?? 'deny';
    else if (key === 'rules' && kind === 'file' && (first === 'user.rules' || first === 'user6.rules')) {
      const bytes = Buffer.from(data, 'base64');
      if (bytes.length > RULES_MAX_BYTES || !isUtf8(bytes)) continue;
      read[first === 'user.rules' ? 'v4' : 'v6'] = {
        text: bytes.toString('utf8'),
        hash: createHash('sha256').update(bytes).digest('hex'),
      };
    }
  }
  return read;
}

/** Reads ufw over `session`: TOOL_FAILED (never the server's stderr) when the script fails. */
export async function readFirewall(
  session: SshSession,
  root: RootReads,
  signal?: AbortSignal,
): Promise<FirewallRead> {
  const marker = newMarker();
  const result = await session.exec(bashCommand(firewallReadScript(marker, root)), {
    maxOutputBytes: 8 * 1024 * 1024,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0)
    throw suiteError('TOOL_FAILED', `Could not read the firewall (exit ${result.code ?? 'signal'}).`);
  refuseCut(result, 'Could not read the firewall');
  return parseFirewallRead(result.stdout, marker);
}

/** The rules the read found, as one list; null when a file is missing or a rule can't be shown. */
export const liveOf = (read: FirewallRead): LiveRules | null =>
  read.v4 === null || read.v6 === null ? null : liveRules({ v4: read.v4.text, v6: read.v6.text }, read.ipv6);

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

export const sameEntry = (a: Entry, b: Entry): boolean =>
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
