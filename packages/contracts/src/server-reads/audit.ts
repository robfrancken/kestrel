import { z } from 'zod';

import { PROVISION_MODULES, type ProvisionModuleId } from '#contracts/applets/deploy/provision';
import { DeployRecordIdSchema, DeployTimeSchema } from '#contracts/applets/deploy/runs';

// Deploy Phase 4 plan §3.3 (2.36.0; DEPLOY-40): a read-only security audit of a Server. One script reads sshd's
// effective settings, the firewall, unattended upgrades, who has sudo, the listening sockets, a pending reboot,
// fail2ban and the security updates waiting, with `sudo -n` per read where root is needed (`partial` without it).
// It changes nothing: a finding names the provisioning module that fixes it, and Fix opens the Provision tab with
// that module's fields set, for the user to review and apply. A finding carries no free text, only a short subject
// (a port, a user), so remote output never reaches a window as prose. Shared with {applet.monitor}'s hardening checks
// (monitor applet design §4.8, §4.13, 2.59.0), which build on the same reads.

export const AUDIT_FINDING_IDS = [
  'passwordLogin', // sshd takes passwords
  'rootLogin', // root may log in with a password, or at all
  'firewallOff',
  'openPort', // a port open to every address and not allowed by a managed rule; subject `0.0.0.0:3306/tcp`
  'noUnattendedUpgrades',
  'sudoNoPassword', // a user with passwordless sudo; subject the user
  'rebootRequired',
  'securityUpdates', // security updates are waiting; subject their count
  'noFail2ban',
  'foreignFirewall', // nftables or iptables hold rules {brand} doesn't manage
] as const;
export type AuditFindingId = (typeof AUDIT_FINDING_IDS)[number];

export const AUDIT_SEVERITIES = ['high', 'medium', 'low', 'info'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

/** The audit's reads, named in `needsSudo` when one needed root and the login has no passwordless sudo. */
export const AUDIT_CHECKS = [
  'sshd',
  'firewall',
  'unattendedUpgrades',
  'sudoUsers',
  'ports',
  'reboot',
  'fail2ban',
  'updates',
] as const;
export type AuditCheck = (typeof AUDIT_CHECKS)[number];

export const AUDIT_FINDINGS_MAX = 100;
export const AUDIT_PORTS_MAX = 200;
export const AUDIT_SUDO_USERS_MAX = 50;
export const AUDIT_SUBJECT_MAX_LENGTH = 200;

/** The provisioning module a finding's Fix opens, or none; shared with {applet.monitor}'s hardening findings. */
export type AuditFix = ProvisionModuleId | null;

export interface ServerAuditFinding {
  id: AuditFindingId;
  severity: AuditSeverity;
  subject: string | null;
  fix: AuditFix; // null: nothing {brand} provisions fixes it (a reboot, a sudoers line)
}

/** A listening socket; `process` only when the audit read it as root; `public`: bound to every address. */
export interface ServerAuditPort {
  protocol: 'tcp' | 'udp';
  address: string;
  port: number;
  process: string | null;
  public: boolean;
}

/** A member of sudo, admin or wheel; `unprompted`: sudo asks it nothing (NOPASSWD), null when unread without root. */
export interface ServerAuditSudoUser {
  name: string;
  unprompted: boolean | null;
}

export interface ServerAudit {
  serverId: string;
  auditedAt: string;
  partial: boolean;
  needsSudo: AuditCheck[];
  findings: ServerAuditFinding[];
  ports: ServerAuditPort[];
  sudoUsers: ServerAuditSudoUser[];
  securityUpdates: number | null;
}

// ── Schemas ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const AuditFindingIdSchema = z.enum(AUDIT_FINDING_IDS);
export const AuditSeveritySchema = z.enum(AUDIT_SEVERITIES);
export const AuditCheckSchema = z.enum(AUDIT_CHECKS);
/** AuditFix's schema. */
export const AuditFixSchema = z.enum(PROVISION_MODULES).nullable();

export const ServerAuditFindingSchema = z.strictObject({
  id: AuditFindingIdSchema,
  severity: AuditSeveritySchema,
  subject: z.string().max(AUDIT_SUBJECT_MAX_LENGTH).nullable(),
  fix: AuditFixSchema,
});

export const ServerAuditPortSchema = z.object({
  protocol: z.enum(['tcp', 'udp']),
  address: z.string().max(64),
  port: z.number().int().min(0).max(65_535),
  process: z.string().max(64).nullable(),
  public: z.boolean(),
});

export const ServerAuditSudoUserSchema = z.object({
  name: z.string().regex(/^[a-z_][a-z0-9_-]{0,31}\$?$/),
  unprompted: z.boolean().nullable(),
});

export const ServerAuditSchema = z.object({
  serverId: DeployRecordIdSchema,
  auditedAt: DeployTimeSchema,
  partial: z.boolean(),
  needsSudo: z.array(AuditCheckSchema).max(AUDIT_CHECKS.length),
  findings: z.array(ServerAuditFindingSchema).max(AUDIT_FINDINGS_MAX),
  ports: z.array(ServerAuditPortSchema).max(AUDIT_PORTS_MAX),
  sudoUsers: z.array(ServerAuditSudoUserSchema).max(AUDIT_SUDO_USERS_MAX),
  securityUpdates: z.number().int().nonnegative().nullable(),
});
