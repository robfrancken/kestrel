import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import {
  SERVER_OPERATIONS_MAX,
  suiteError,
  type FirewallRule,
  type Server,
  type ServerChangeRequest,
  type ServerChangeWarning,
  type ServerFirewall,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import type { RootPrivilege } from '#core/applets/deploy/jobs/privilege';
import { refusal } from '#core/applets/deploy/refusals';
import { bashCommand, framedLines, newMarker } from '#core/applets/deploy/remote';
import { unquote } from '#core/servers/probe';
import { shellQuote } from '#core/util/shell-quote';
import type { AreaGuard, AreaModule } from '../area';
import { checkGuard, parseSshConnection, type GuardClient } from '../guard';
import { checkRules, liveRules, ruleCommands, type LiveRules } from './firewall-rules';

// The firewall area (deploy Phase 2 plan §3.5, §4.2; DEPLOY-28): ufw, server-level, at the `provision` rung.
//
// It reads ufw's rules from ufw's own files, as root (firewall-rules.ts parses them). A rule FirewallRule can't hold
// (every port, several ports, an interface, an outgoing or routed rule, `reject`, logging) is never shown, so it is
// never deleted unseen: the firewall then shows as null and its change sets refuse.
//
// A change set takes the whole desired list in order and becomes ufw argv (firewall-rules.ts): deletes by number
// (`ufw --force delete <n>`: one family's tuple each), then adds. Before anything, the guard
// (changes/guard.ts) checks the rules the change set leaves against the $SSH_CONNECTION the read reports, and again,
// once the change set is approved, against a fresh read over a new connection (`guard.recheck`, which also refuses
// `changedSincePlan` when ufw's files or IPv6 switch changed since the plan). The job verifies
// ufw's files against their hashes as planned (the numbers depend on them) and arms a timed revert before its first
// ufw argv (changes/apply.sh); only a connection the core opens after the change cancels it (jobs/guard.ts).

type FirewallRequest = Extract<ServerChangeRequest, { area: 'firewall' }>;

/** The read script's first line, so tests can tell it apart. */
export const FIREWALL_READ_HEADER = '# firewall (read-only)';
/** How long the core has after a firewall change to reach the Server from a new connection. */
export const GUARD_SECONDS = 120;
/** What each ufw argv may take before the guard's time starts (ufw reloads its chains on each one). */
export const COMMAND_SECONDS = 5;

const RULES_MAX_BYTES = 1024 * 1024;
const POLICIES: Record<string, ServerFirewall['defaultIncoming']> = {
  DROP: 'deny',
  ACCEPT: 'allow',
  REJECT: 'reject',
};

// ── Reading ufw ──────────────────────────────────────────────────────────────────────────────────────────────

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
export function firewallReadScript(marker: string, root: RootPrivilege): string {
  return [
    FIREWALL_READ_HEADER,
    `K=${shellQuote(marker)}`,
    'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
    `say() { local IFS=$'\\037'; printf '\\036%s\\037%s\\n' "$K" "$*"; }`,
    // One line of a value, cut on the server, with no control character that could frame a line of its own.
    `line() { head -c 512 | head -n 1 | tr -d '\\000-\\037\\177'; }`,
    root === 'sudo' ? 'r() { sudo -n -- "$@"; }' : 'r() { "$@"; }',
    `say ssh "$(printf '%s' "\${SSH_CONNECTION:-}" | line)"`,
    `say enabled "$(sed -n 's/^ENABLED=//p' /etc/ufw/ufw.conf 2>/dev/null | line)"`,
    `say ipv6 "$(sed -n 's/^IPV6=//p' /etc/default/ufw 2>/dev/null | line)"`,
    `say input "$(sed -n 's/^DEFAULT_INPUT_POLICY=//p' /etc/default/ufw 2>/dev/null | line)"`,
    `for f in user.rules user6.rules; do if r test -f "/etc/ufw/$f"; then ` +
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

/**
 * ufw as a fresh install of it is (deploy Phase 3 plan §1.2 item 11): off, IPv6 on, incoming denied, and no rule, for a
 * provisioning plan made before `base` installs ufw. The run plans the firewall again over the real files once ufw is
 * there, and applies it only when that plan's operations are these; the job checks those files' own hashes.
 */
export function emptyFirewallRead(client: GuardClient): FirewallRead {
  const empty = { text: '', hash: createHash('sha256').update('').digest('hex') };
  return { client, active: false, ipv6: true, defaultIncoming: 'deny', v4: empty, v6: { ...empty } };
}

/** Reads ufw over `session`: TOOL_FAILED (never the server's stderr) when the script fails. */
export async function readFirewall(
  session: SshSession,
  root: RootPrivilege,
  signal?: AbortSignal,
): Promise<FirewallRead> {
  const marker = newMarker();
  const result = await session.exec(bashCommand(firewallReadScript(marker, root)), {
    maxOutputBytes: 8 * 1024 * 1024,
    ...(signal === undefined ? {} : { signal }),
  });
  if (result.code !== 0)
    throw suiteError('TOOL_FAILED', `Could not read the firewall (exit ${result.code ?? 'signal'}).`);
  return parseFirewallRead(result.stdout, marker);
}

/** The rules the read found, as one list; null when a file is missing or a rule can't be shown. */
export const liveOf = (read: FirewallRead): LiveRules | null =>
  read.v4 === null || read.v6 === null ? null : liveRules({ v4: read.v4.text, v6: read.v6.text }, read.ipv6);

const noClient = (server: Server) =>
  suiteError(
    'TOOL_FAILED',
    `Could not tell which address this machine reaches ${server.name} from ($SSH_CONNECTION is empty), so its firewall isn’t changed.`,
  );

function guardOf(
  read: FirewallRead,
  rules: FirewallRule[] | null,
  commands: number,
  context: { server: Server; root: RootPrivilege },
): AreaGuard {
  return {
    async recheck(session, signal) {
      const fresh = await readFirewall(session, context.root, signal);
      // The approved argv fit ufw as it was read: its rule files (the deletes name rules by number) and its IPv6
      // switch (which families a rule from anywhere is added for). The job checks the files again before it arms.
      if (fresh.v4?.hash !== read.v4?.hash || fresh.v6?.hash !== read.v6?.hash || fresh.ipv6 !== read.ipv6)
        throw refusal(
          'INVALID_INPUT',
          'changedSincePlan',
          `ufw’s rules on ${context.server.name} changed since these changes were made: nothing was changed`,
          'Review the changes again to see the rules as they are now.',
        );
      if (fresh.client === null) throw noClient(context.server);
      checkGuard(rules, fresh.client, { ipv6: read.ipv6 });
    },
    job: {
      hashes: { v4: read.v4?.hash ?? '', v6: read.v6?.hash ?? '' },
      seconds: GUARD_SECONDS + COMMAND_SECONDS * commands,
    },
  };
}

export const firewall: AreaModule<FirewallRequest, FirewallRead> = {
  reads: () => ({ paths: [], appUser: false }),

  inspect({ session, server, probe, privilege, signal }) {
    if (probe.tools.ufw === null)
      throw refusal('INVALID_INPUT', 'toolMissing', `ufw isn’t installed on ${server.name}`);
    return readFirewall(session, privilege, signal);
  },

  plan({ request, server, privilege, inspected: read }) {
    if (read === undefined) throw new Error('A firewall change set is planned from what inspect read');
    if (read.v4 === null || read.v6 === null)
      throw suiteError(
        'TOOL_FAILED',
        `Could not read ufw’s rules on ${server.name} (/etc/ufw/user.rules, user6.rules).`,
      );
    const live = liveOf(read);
    if (live === null)
      throw refusal(
        'INVALID_INPUT',
        'notManaged',
        withBrand(
          `${server.name}’s firewall has rules {applet.deploy} can’t show, so it doesn’t change them`,
        ),
        'Rules for every port, several ports, an app profile (allow OpenSSH, say), an interface, outgoing or routed traffic, `reject` or logging: change or remove them with ufw on the server first.',
      );
    if (read.client === null) throw noClient(server);
    if (request.action === 'apply') checkRules(request.rules, read.ipv6, server.name);
    // The rules ufw holds once the change set is applied; null once it filters nothing.
    const after =
      request.action === 'disable' ? null : request.action === 'apply' ? request.rules : live.rules;
    const { sshRestricted } = checkGuard(after, read.client, { ipv6: read.ipv6 });
    // `apply` with `enable` turns ufw on last, under the same guard: a fresh server's rules and its switch are one
    // change set, so the guard checks the rules ufw starts with (deploy Phase 3 plan §1.2 item 11). On a ufw that is
    // on already, `ufw --force enable` changes nothing.
    const enable = request.action === 'apply' && request.enable === true;
    const argv =
      request.action === 'apply'
        ? [...ruleCommands(live, request.rules, read.ipv6), ...(enable ? [['ufw', '--force', 'enable']] : [])]
        : request.action === 'enable'
          ? read.active
            ? []
            : [['ufw', '--force', 'enable']]
          : read.active
            ? [['ufw', 'disable']]
            : [];
    if (argv.length > SERVER_OPERATIONS_MAX)
      throw suiteError(
        'INVALID_INPUT',
        `These rules take ${argv.length} ufw commands, more than one change set runs: change fewer rules at once`,
      );
    const warnings: ServerChangeWarning[] = [
      ...(sshRestricted ? (['sshRestricted'] as const) : []),
      ...(request.action === 'apply' && !read.active && !enable ? (['firewallInactive'] as const) : []),
    ];
    return {
      riskClass: 'provision',
      operations: argv.map((words) => ({ kind: 'command', argv: words, why: 'firewall' })),
      warnings,
      ...(argv.length === 0
        ? {}
        : {
            guard: guardOf(read, after === null ? null : [...after], argv.length, {
              server,
              root: privilege,
            }),
          }),
    };
  },

  async state({ session, root, probe, signal }) {
    if (root === null || probe.tools.ufw === null) return { firewall: null };
    let read: FirewallRead;
    try {
      read = await readFirewall(session, root, signal);
    } catch {
      // The page shows the files without it.
      return { firewall: null };
    }
    const live = liveOf(read);
    return {
      firewall:
        live === null
          ? null
          : { active: read.active, defaultIncoming: read.defaultIncoming, rules: live.rules },
    };
  },
};
