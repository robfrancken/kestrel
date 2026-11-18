import {
  AUDIT_FINDING_IDS,
  AUDIT_SEVERITIES,
  type ServerAudit,
  type ServerAuditFinding,
  type ServerAuditPort,
  type ServerFirewall,
} from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { hostOf } from './areas-provision';
import { machineOf, serverRecord } from './machine';
import { deployStore } from './store';

// The read-only audit in the mock (deploy Phase 4 plan §3.3): findings read off the fake Server's host and machine,
// each naming the provisioning module that fixes it, ordered as the core orders them. It changes nothing. Without
// root or passwordless sudo the reads that need root are left out (`partial`), as on shop-prod: sshd's settings, ufw,
// whether sudo asks for a password, and the processes behind the ports, which are still listed.

const ROOT_CHECKS = ['sshd', 'firewall', 'sudoUsers', 'ports'] as const;
/** The ports a provisioned Server serves to everyone: SSH's and nginx's. */
const SERVED_PORTS: ReadonlySet<number> = new Set([22, 80, 443]);

/** How ufw treats a connection to `port` from anywhere, as the core reads it: its first rule from anywhere decides. */
function throughFirewall(firewall: ServerFirewall, port: ServerAuditPort): 'default' | 'rule' | 'closed' {
  if (!firewall.active) return 'default';
  for (const rule of firewall.rules) {
    if (rule.from !== 'any' || (rule.proto !== 'any' && rule.proto !== port.protocol)) continue;
    if (port.port < rule.port || port.port > (rule.toPort ?? rule.port)) continue;
    return rule.action === 'deny' ? 'closed' : 'rule';
  }
  return firewall.defaultIncoming === 'allow' ? 'default' : 'closed';
}

const rank = (finding: ServerAuditFinding): number =>
  AUDIT_SEVERITIES.indexOf(finding.severity) * AUDIT_FINDING_IDS.length +
  AUDIT_FINDING_IDS.indexOf(finding.id);

export function runAudit(mock: MockState, serverId: string): ServerAudit {
  const server = serverRecord(mock, serverId);
  const machine = machineOf(mock, serverId);
  const host = hostOf(mock, server);
  const root = machine.privilege === 'root' || machine.privilege === 'sudo';
  const findings: ServerAuditFinding[] = [];
  const find = (finding: ServerAuditFinding) => findings.push(finding);

  if (root && host.sshd.passwordLogin)
    find({ id: 'passwordLogin', severity: 'high', subject: null, fix: 'ssh' });
  if (root && host.sshd.rootLogin !== 'no')
    find({
      id: 'rootLogin',
      severity: host.sshd.rootLogin === 'yes' ? 'high' : 'low',
      subject: null,
      fix: 'ssh',
    });

  const nginx = machine.services.length > 0 || host.packages.has('nginx');
  const ports: ServerAuditPort[] = [
    { protocol: 'tcp', address: '0.0.0.0', port: 22, process: root ? 'sshd' : null, public: true },
    ...(nginx
      ? [80, 443].map((port) => ({
          protocol: 'tcp' as const,
          address: '0.0.0.0',
          port,
          process: root ? 'nginx' : null,
          public: true,
        }))
      : []),
    ...machine.services
      .filter((service) => service.active)
      .map((service) => ({
        protocol: 'tcp' as const,
        address: service.id === 'redis' ? '127.0.0.1' : '0.0.0.0',
        port: { mysql: 3306, mariadb: 3306, postgresql: 5432, redis: 6379 }[service.id],
        process: root ? service.id : null,
        public: service.id !== 'redis',
      })),
  ];
  if (root) {
    if (!machine.firewall.active)
      find({ id: 'firewallOff', severity: 'high', subject: null, fix: 'firewall' });
    for (const port of ports) {
      if (!port.public || SERVED_PORTS.has(port.port)) continue;
      const through = throughFirewall(machine.firewall, port);
      if (through !== 'closed')
        find({
          id: 'openPort',
          severity: through === 'rule' ? 'medium' : 'high',
          subject: `${port.address}:${port.port}/${port.protocol}`,
          fix: 'firewall',
        });
    }
    // The login's own passwordless sudo is how the audit and every change set run: not a finding.
    for (const [name, user] of host.users)
      if (user.sudo && name !== 'root' && name !== server.user)
        find({ id: 'sudoNoPassword', severity: 'medium', subject: name, fix: null });
  }
  const upgrades = host.packages.has('unattended-upgrades') || host.profile?.unattendedUpgrades === true;
  if (!upgrades)
    find({ id: 'noUnattendedUpgrades', severity: 'medium', subject: null, fix: 'unattendedUpgrades' });
  if (!host.packages.has('fail2ban') && host.profile?.fail2ban !== true)
    find({ id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban' });
  // Unattended upgrades install them by themselves once they are on.
  find({
    id: 'securityUpdates',
    severity: 'medium',
    subject: '3',
    fix: upgrades ? null : 'unattendedUpgrades',
  });

  const audit: ServerAudit = {
    serverId,
    auditedAt: mock.iso(),
    partial: !root,
    needsSudo: root ? [] : [...ROOT_CHECKS],
    findings: findings
      .map((finding, at) => ({ finding, at }))
      .sort((a, b) => rank(a.finding) - rank(b.finding) || a.at - b.at)
      .map(({ finding }) => finding),
    ports: root ? ports : ports.map((port) => ({ ...port, process: null })),
    sudoUsers: [...host.users]
      .filter(([name, user]) => user.sudo && name !== 'root')
      .map(([name]) => ({ name, unprompted: root ? true : null })),
    securityUpdates: 3,
  };
  deployStore(mock).audits.set(serverId, audit);
  return structuredClone(audit);
}

export function lastAudit(mock: MockState, serverId: string): ServerAudit | null {
  serverRecord(mock, serverId);
  const audit = deployStore(mock).audits.get(serverId);
  return audit === undefined ? null : structuredClone(audit);
}
