import {
  AUDIT_FINDING_IDS,
  AUDIT_FINDINGS_MAX,
  AUDIT_SEVERITIES,
  type ServerAuditFinding,
  type ServerAuditPort,
} from '@suite/contracts';

import type { AuditRead } from './audit';
import { liveOf, type FirewallRead } from './firewall-read';

// The security audit's findings (moved from deploy's audit, monitor applet design §7, WP 16.13): pure, from what the
// audit's script read (audit.ts) and ufw (firewall-read.ts). Each finding has a fixed id, a severity, a short subject
// and the provisioning module that fixes it, if one does. deploy.audit.* answers with them, and {applet.monitor}'s
// hardening checks build on them.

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

/** A port bound to every address, and how the firewall treats it (null: ufw unread, without root). */
export interface ExposedPort {
  port: ServerAuditPort;
  through: 'default' | 'rule' | 'closed' | null;
}

/** The ports bound to every address but sshd's and nginx's, once per port and protocol, each with the firewall's say. */
export function exposedPorts({ read, ufwInstalled, firewall }: AuditInputs): ExposedPort[] {
  const ssh = read.sshd?.ports.length ? read.sshd.ports : [22];
  const exposed = new Map<string, ExposedPort>();
  for (const port of read.ports) {
    const key = `${port.port}/${port.protocol}`;
    if (!port.public || ssh.includes(port.port) || SERVED_PORTS.has(port.port) || exposed.has(key)) continue;
    // No ufw at all lets everything through; ufw unread (no root) can't say.
    const through = !ufwInstalled ? 'default' : firewall === null ? null : throughFirewall(firewall, port);
    exposed.set(key, { port, through });
  }
  return [...exposed.values()];
}

/** Ports open to every address that the firewall lets through. */
function openPorts(inputs: AuditInputs): ServerAuditFinding[] {
  return exposedPorts(inputs)
    .filter(({ through }) => through === 'default' || through === 'rule')
    .map(({ port, through }) => ({
      id: 'openPort',
      severity: through === 'rule' ? 'medium' : 'high',
      subject: `${port.address}:${port.port}/${port.protocol}`,
      fix: 'firewall',
    }));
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
