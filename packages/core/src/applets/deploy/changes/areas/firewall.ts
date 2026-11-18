import { createHash } from 'node:crypto';

import { withBrand } from '@suite/brand';
import {
  SERVER_OPERATIONS_MAX,
  suiteError,
  type FirewallRule,
  type Server,
  type ServerChangeRequest,
  type ServerChangeWarning,
} from '@suite/contracts';

import type { RootPrivilege } from '#core/applets/deploy/jobs/privilege';
import { refusal } from '#core/applets/deploy/refusals';
import type { GuardClient } from '#core/servers/addresses';
import { liveOf, readFirewall, type FirewallRead } from '#core/servers/firewall-read';
import type { AreaGuard, AreaModule } from '../area';
import { checkGuard } from '../guard';
import { checkRules, ruleCommands } from './firewall-rules';

// The firewall area (deploy Phase 2 plan §3.5, §4.2; DEPLOY-28): ufw, server-level, at the `provision` rung.
//
// It reads ufw's rules from ufw's own files, as root (servers/firewall-read.ts, shared core). A rule FirewallRule can't hold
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

/** How long the core has after a firewall change to reach the Server from a new connection. */
export const GUARD_SECONDS = 120;
/** What each ufw argv may take before the guard's time starts (ufw reloads its chains on each one). */
export const COMMAND_SECONDS = 5;

/**
 * ufw as a fresh install of it is (deploy Phase 3 plan §1.2 item 11): off, IPv6 on, incoming denied, and no rule, for a
 * provisioning plan made before `base` installs ufw. The run plans the firewall again over the real files once ufw is
 * there, and applies it only when that plan's operations are these; the job checks those files' own hashes.
 */
export function emptyFirewallRead(client: GuardClient): FirewallRead {
  const empty = { text: '', hash: createHash('sha256').update('').digest('hex') };
  return { client, active: false, ipv6: true, defaultIncoming: 'deny', v4: empty, v6: { ...empty } };
}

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
