import { AUDIT_CHECKS, suiteError, type AuditCheck, type ServerAudit } from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { readAudit } from '#core/servers/audit';
import { auditFindings } from '#core/servers/audit-findings';
import { readFirewall } from '#core/servers/firewall-read';
import { probeServer } from '#core/servers/probe';
import { withDeadline } from '#core/servers/read';
import { withSession } from '#core/servers/remote';
import type { OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';
import { rootOf } from '#core/servers/probe';

// deploy.audit.run and deploy.audit.last (deploy Phase 4 plan §3.3, Q6; DEPLOY-40): a read-only security audit of a
// saved Server, on the user's press, over one session. The probe says whether the login may read as root; the audit's
// script (servers/audit.ts) reads sshd, unattended upgrades, the admin groups, the listening sockets, a pending reboot,
// fail2ban, the security updates waiting and other firewalls' rules; and, as root, the firewall area's own reader reads
// ufw. Without root or passwordless sudo the reads that need it are left out and named in `needsSudo` (`partial`).
//
// It changes nothing. Each finding names the provisioning module that fixes it, if one does, and the Server page's Fix
// opens the Provision tab with that module's fields set, for the user to plan and apply there. The result is kept as the
// Server's last audit: findings, ports and names, never the Server's output.

export interface ServerAuditsDeps {
  store: Pick<AppStore, 'servers' | 'serverAudits'>;
  /** A connected session to the Server; the caller closes it. */
  open(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<SshSession>;
  now?: () => Date;
}

export interface ServerAudits {
  /** NOT_FOUND for a Server that isn't saved. */
  run(serverId: string, origin: OriginPort, signal?: AbortSignal): Promise<ServerAudit>;
  /** The Server's last audit, or null; NOT_FOUND for a Server that isn't saved. */
  last(serverId: string): ServerAudit | null;
}

/** The reads that need root: sshd -T, ufw's rule files and other firewalls, `sudo -l -U`, and process names. */
const ROOT_CHECKS: readonly AuditCheck[] = ['sshd', 'firewall', 'sudoUsers', 'ports'];
/** How long the firewall area's reader may take (review of #402: it has no deadline of its own). */
const FIREWALL_TIMEOUT_MS = 30_000;

export function createServerAudits(deps: ServerAuditsDeps): ServerAudits {
  const { store, now = () => new Date() } = deps;
  const saved = (serverId: string) => {
    if (!store.servers.get(serverId)) throw suiteError('NOT_FOUND', `Server ${serverId} not found`);
  };
  return {
    async run(serverId, origin, signal) {
      saved(serverId);
      const login = store.servers.get(serverId)?.user ?? '';
      const audit = await withSession(
        () => deps.open(serverId, origin, signal),
        async (session): Promise<ServerAudit> => {
          const probe = await probeServer(session, signal);
          const root = rootOf(probe.privilege);
          const read = await readAudit(session, root, signal);
          const ufwInstalled = probe.tools.ufw !== null;
          const firewall =
            root !== null && ufwInstalled
              ? await withDeadline({ name: 'audit', timeoutMs: FIREWALL_TIMEOUT_MS }, signal, (stop) =>
                  readFirewall(session, root, stop),
                )
              : null;
          // Without root, every root read; with it, sshd when `sshd -T` still failed, so its two checks never
          // drop out quietly (review of #402).
          const needsSudo = AUDIT_CHECKS.filter((check) =>
            root === null ? ROOT_CHECKS.includes(check) : check === 'sshd' && read.sshd === null,
          );
          return {
            serverId,
            auditedAt: now().toISOString(),
            partial: needsSudo.length > 0,
            needsSudo,
            findings: auditFindings({ read, ufwInstalled, firewall, login }),
            ports: read.ports,
            sudoUsers: read.sudoUsers,
            securityUpdates: read.securityUpdates,
          };
        },
      );
      // The Server may have been removed while it was read: its audit goes with it.
      if (store.servers.get(serverId)) store.serverAudits.put(audit);
      return audit;
    },
    last(serverId) {
      saved(serverId);
      return store.serverAudits.get(serverId);
    },
  };
}
