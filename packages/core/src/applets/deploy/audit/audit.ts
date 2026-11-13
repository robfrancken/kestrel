import {
  AUDIT_CHECKS,
  AUDIT_FINDING_IDS,
  AUDIT_FINDINGS_MAX,
  AUDIT_SEVERITIES,
  suiteError,
  type AuditCheck,
  type ServerAudit,
  type ServerAuditFinding,
  type ServerAuditPort,
} from '@suite/contracts';
import type { SshSession } from '@suite/ssh';

import { readAudit, type AuditRead } from '#core/servers/audit';
import { probeServer } from '#core/servers/probe';
import { withDeadline } from '#core/servers/read';
import type { OriginPort } from '#core/services';
import type { AppStore } from '#core/store/types';
import { liveOf, readFirewall, type FirewallRead } from '../changes/areas/firewall';
import { rootOf } from '../provision/check';
import { withSession } from '#core/servers/remote';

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
/** The ports a provisioned Server serves to everyone besides sshd's own: nginx's. */
const SERVED_PORTS: ReadonlySet<number> = new Set([80, 443]);

/** What the audit read: the script's facts, and ufw (null when it isn't installed, or unread without root). */
export interface AuditInputs {
  read: AuditRead;
  ufwInstalled: boolean;
  firewall: FirewallRead | null;
  /** The Server's own login, whose passwordless sudo every change set needs (review of #402): never a finding. */
  login: string;
}

/**
 * How ufw treats a connection to `port` from anywhere: through by default (`default`), through by a rule (`rule`),
 * or closed; null when its rules can't be read. ufw takes the first rule that matches; a rule from one network only
 * doesn't match everyone.
 */
function throughFirewall(
  firewall: FirewallRead,
  port: ServerAuditPort,
): 'default' | 'rule' | 'closed' | null {
  if (!firewall.active) return 'default';
  const rules = liveOf(firewall)?.rules;
  if (rules === undefined) return null;
  for (const rule of rules) {
    if (rule.from !== 'any' || (rule.proto !== 'any' && rule.proto !== port.protocol)) continue;
    if (port.port < rule.port || port.port > (rule.toPort ?? rule.port)) continue;
    return rule.action === 'deny' ? 'closed' : 'rule';
  }
  return firewall.defaultIncoming === 'allow' ? 'default' : 'closed';
}

/** Ports open to every address that the firewall lets through, once per port and protocol. */
function openPorts({ read, ufwInstalled, firewall }: AuditInputs): ServerAuditFinding[] {
  const ssh = read.sshd?.ports.length ? read.sshd.ports : [22];
  const findings = new Map<string, ServerAuditFinding>();
  for (const port of read.ports) {
    const key = `${port.port}/${port.protocol}`;
    if (!port.public || ssh.includes(port.port) || SERVED_PORTS.has(port.port) || findings.has(key)) continue;
    // No ufw at all lets everything through; ufw unread (no root) can't say.
    const through = !ufwInstalled ? 'default' : firewall === null ? null : throughFirewall(firewall, port);
    if (through === null || through === 'closed') continue;
    findings.set(key, {
      id: 'openPort',
      severity: through === 'rule' ? 'medium' : 'high',
      subject: `${port.address}:${port.port}/${port.protocol}`,
      fix: 'firewall',
    });
  }
  return [...findings.values()];
}

/** The findings, most severe first, then in AUDIT_FINDING_IDS' order; at most AUDIT_FINDINGS_MAX. */
export function auditFindings(inputs: AuditInputs): ServerAuditFinding[] {
  const { read, ufwInstalled, firewall, login } = inputs;
  const findings: ServerAuditFinding[] = [];
  const find = (finding: ServerAuditFinding) => findings.push(finding);
  const { sshd } = read;
  if (sshd && (sshd.passwordAuthentication || (sshd.kbdInteractiveAuthentication && sshd.usePam)))
    find({ id: 'passwordLogin', severity: 'high', subject: null, fix: 'ssh' });
  if (sshd && sshd.permitRootLogin !== null && sshd.permitRootLogin !== 'no')
    find({
      id: 'rootLogin',
      severity: sshd.permitRootLogin === 'yes' ? 'high' : 'low',
      subject: null,
      fix: 'ssh',
    });
  if (!ufwInstalled || firewall?.active === false)
    find({ id: 'firewallOff', severity: 'high', subject: null, fix: 'firewall' });
  findings.push(...openPorts(inputs));
  if (!read.unattendedUpgrades)
    find({ id: 'noUnattendedUpgrades', severity: 'medium', subject: null, fix: 'unattendedUpgrades' });
  for (const user of read.sudoUsers)
    if (user.unprompted === true && user.name !== 'root' && user.name !== login)
      find({ id: 'sudoNoPassword', severity: 'medium', subject: user.name, fix: null });
  if (read.rebootRequired) find({ id: 'rebootRequired', severity: 'low', subject: null, fix: null });
  if (read.securityUpdates !== null && read.securityUpdates > 0)
    find({
      id: 'securityUpdates',
      severity: 'medium',
      subject: String(read.securityUpdates),
      // Unattended upgrades install them by themselves once they are on.
      fix: read.unattendedUpgrades ? null : 'unattendedUpgrades',
    });
  if (!read.fail2ban) find({ id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban' });
  if (read.foreignRules !== null && read.foreignRules > 0)
    find({ id: 'foreignFirewall', severity: 'medium', subject: String(read.foreignRules), fix: null });
  const rank = (finding: ServerAuditFinding) =>
    AUDIT_SEVERITIES.indexOf(finding.severity) * AUDIT_FINDING_IDS.length +
    AUDIT_FINDING_IDS.indexOf(finding.id);
  return findings
    .map((finding, at) => ({ finding, at }))
    .sort((a, b) => rank(a.finding) - rank(b.finding) || a.at - b.at)
    .slice(0, AUDIT_FINDINGS_MAX)
    .map(({ finding }) => finding);
}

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
          const root = rootOf(probe);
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
