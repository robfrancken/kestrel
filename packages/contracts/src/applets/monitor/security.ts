import { z } from 'zod';

import { EnvironmentKeySchema } from '#contracts/projects';
import {
  AuditFixSchema,
  AuditSeveritySchema,
  type AuditFix,
  type AuditSeverity,
} from '#contracts/server-reads/audit';
import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.8, MON-26 and MON-27 (WP 16.9, Phase 2): hardening checks and the certificates nginx
// serves. Both build on the shared audit's reads (server-reads/audit.ts). A finding carries an id and a short subject
// (a port, a user, an app), never the server's prose; debug mode is two facts read on the server, never a `.env` value.

/** The checks (§4.8), each with a fixed id. */
export const MONITOR_HARDENING_IDS = [
  'sshPasswordLogin',
  'sshRootLogin',
  'firewallOff',
  'publicPort',
  'noFail2ban',
  'noUnattendedUpgrades',
  'sudoNoPassword',
  'timeNotSynced',
  'appDebugInProduction',
  'envReadable',
  'gitInWebRoot',
  'phpDisplayErrors',
  'weakTlsProtocols',
] as const;
export type MonitorHardeningId = (typeof MONITOR_HARDENING_IDS)[number];
export const MonitorHardeningIdSchema = z.enum(MONITOR_HARDENING_IDS);

export const MONITOR_HARDENING_SUBJECT_MAX = 200;
export const MONITOR_HARDENING_FINDINGS_MAX = 200;

/**
 * One finding. `fix` names the provisioning module that fixes it ({applet.deploy}'s Provision tab, through
 * `deploy.openServer`'s `fix`), or null for a how-to. `target` is the app's Project environment, for the findings an
 * environment's Open fixes (`appDebugInProduction`).
 */
export interface MonitorHardeningFinding {
  id: MonitorHardeningId;
  severity: AuditSeverity;
  subject: string | null;
  fix: AuditFix;
  target: { projectId: string; environmentKey: string } | null;
  status: 'open' | 'fixed';
  firstSeenAt: string;
  fixedAt: string | null;
}

export const MonitorHardeningFindingSchema = z.object({
  id: MonitorHardeningIdSchema,
  severity: AuditSeveritySchema,
  subject: z.string().max(MONITOR_HARDENING_SUBJECT_MAX).nullable(),
  fix: AuditFixSchema,
  target: z.object({ projectId: MonitorIdSchema, environmentKey: EnvironmentKeySchema }).nullable(),
  status: z.enum(['open', 'fixed']),
  firstSeenAt: MonitorTimeSchema,
  fixedAt: MonitorTimeSchema.nullable(),
});

/** A server's hardening: its findings, and the checks the login couldn't run (they need root or the read helper). */
export interface MonitorHardening {
  checkedAt: string | null;
  findings: MonitorHardeningFinding[];
  unread: MonitorHardeningId[];
}

export const MonitorHardeningSchema = z.object({
  checkedAt: MonitorTimeSchema.nullable(),
  findings: z.array(MonitorHardeningFindingSchema).max(MONITOR_HARDENING_FINDINGS_MAX),
  unread: z.array(MonitorHardeningIdSchema).max(MONITOR_HARDENING_IDS.length),
});

// ── Certificates ─────────────────────────────────────────────────────────────────────────────────────────────────

export const MONITOR_CERTIFICATES_MAX = 200;
export const MONITOR_CERTIFICATE_NAMES_MAX = 20;

/** Why a name's certificate couldn't be read: nginx didn't answer for it, the read timed out, or it didn't parse. */
export const MONITOR_CERTIFICATE_ERRORS = ['noAnswer', 'timeout', 'unreadable'] as const;

/**
 * A certificate nginx serves, read on the server against its own nginx (§4.8): {brand} never reaches the app's
 * domains. `checkedName` is the name it asked for (a wildcard's concrete name from the same block). `renewal` is the
 * renew timer's last run: certbot's or snap's, or none found.
 */
export interface MonitorCertificate {
  serverName: string;
  checkedName: string;
  expiresAt: string | null;
  issuer: string | null;
  names: string[];
  error: (typeof MONITOR_CERTIFICATE_ERRORS)[number] | null;
  renewal: { timer: 'certbot' | 'snap' | null; lastRunAt: string | null; ok: boolean | null };
}

const hostName = z.string().min(1).max(253);

export const MonitorCertificateSchema = z.object({
  serverName: hostName,
  checkedName: hostName,
  expiresAt: MonitorTimeSchema.nullable(),
  issuer: MonitorNameSchema.nullable(),
  names: z.array(hostName).max(MONITOR_CERTIFICATE_NAMES_MAX),
  error: z.enum(MONITOR_CERTIFICATE_ERRORS).nullable(),
  renewal: z.object({
    timer: z.enum(['certbot', 'snap']).nullable(),
    lastRunAt: MonitorTimeSchema.nullable(),
    ok: z.boolean().nullable(),
  }),
});

export interface MonitorCertificates {
  checkedAt: string | null;
  certificates: MonitorCertificate[];
}

export const MonitorCertificatesSchema = z.object({
  checkedAt: MonitorTimeSchema.nullable(),
  certificates: z.array(MonitorCertificateSchema).max(MONITOR_CERTIFICATES_MAX),
});
