import type { ServerAudit, ServerAuditFinding, ServerAuditPort } from '@suite/contracts';

import type { MockState } from '#mock-core/runtime/state';
import { hostOf } from './areas-provision';
import { machineOf, serverRecord } from './machine';
import { deployStore } from './store';

// The read-only audit in the mock (deploy Phase 4 plan §3.3): findings read off the fake Server's host and machine,
// each naming the provisioning module that fixes it. It changes nothing. Without root or passwordless sudo the
// reads that need root are left out (`partial`), as on shop-prod.

const ROOT_CHECKS = ['sudoUsers', 'ports', 'firewall'] as const;

export function runAudit(mock: MockState, serverId: string): ServerAudit {
  const server = serverRecord(mock, serverId);
  const machine = machineOf(mock, serverId);
  const host = hostOf(mock, server);
  const root = machine.privilege === 'root' || machine.privilege === 'sudo';
  const findings: ServerAuditFinding[] = [];
  const find = (finding: ServerAuditFinding) => findings.push(finding);

  if (host.sshd.passwordLogin) find({ id: 'passwordLogin', severity: 'high', subject: null, fix: 'ssh' });
  if (host.sshd.rootLogin === 'yes') find({ id: 'rootLogin', severity: 'high', subject: null, fix: 'ssh' });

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
    const allowed = new Set(
      machine.firewall.rules.filter((rule) => rule.action === 'allow').map((rule) => rule.port),
    );
    for (const port of ports)
      if (
        port.public &&
        ![22, 80, 443].includes(port.port) &&
        (!machine.firewall.active || allowed.has(port.port))
      )
        find({
          id: 'openPort',
          severity: 'high',
          subject: `${port.address}:${port.port}/${port.protocol}`,
          fix: 'firewall',
        });
    for (const [name, user] of host.users)
      if (user.sudo && name !== 'root')
        find({ id: 'sudoNoPassword', severity: 'medium', subject: name, fix: null });
  }
  if (!host.packages.has('unattended-upgrades') && host.profile?.unattendedUpgrades !== true)
    find({ id: 'noUnattendedUpgrades', severity: 'medium', subject: null, fix: 'unattendedUpgrades' });
  if (!host.packages.has('fail2ban') && host.profile?.fail2ban !== true)
    find({ id: 'noFail2ban', severity: 'low', subject: null, fix: 'fail2ban' });
  find({ id: 'securityUpdates', severity: 'low', subject: '3', fix: 'unattendedUpgrades' });

  const audit: ServerAudit = {
    serverId,
    auditedAt: mock.iso(),
    partial: !root,
    needsSudo: root ? [] : [...ROOT_CHECKS],
    findings,
    ports: root ? ports : [],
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
