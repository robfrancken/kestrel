import { z } from 'zod';

import { hasControl, utf8Text } from '#contracts/text';
import {
  MonitorLocationSchema,
  MonitorPackageSchema,
  MonitorScopeSchema,
  type MonitorLocation,
  type MonitorPackage,
  type MonitorScope,
} from './inventory';
import { MonitorIdSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.6 and MON-22 to MON-24 (WP 16.9, Phase 2): what OSV's data says about the inventory. A
// finding is one (vulnerability, package, installed version, location); records sharing an alias are one
// vulnerability. Everything here came from OSV: bounded, plain text, shown as text (never Markdown or HTML), and its
// links open only when they are https.

/** Bands from CVSS (≥ 9.0 critical, ≥ 7.0 high, ≥ 4.0 medium, above 0 low), or the distro's or GitHub's own rating. */
export const MONITOR_VULN_SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
export type MonitorVulnSeverity = (typeof MONITOR_VULN_SEVERITIES)[number];
export const MonitorVulnSeveritySchema = z.enum(MONITOR_VULN_SEVERITIES);

/**
 * What set `severity`, first that applies (§4.6 step 7): the distro's own rating, a CVSS 4.0 or 3.x vector, GitHub's
 * rating; null when nothing rated it (`unknown`, shown and never alerted).
 */
export const MONITOR_SCORE_SOURCES = ['distro', 'cvss4', 'cvss3', 'ghsa'] as const;
export type MonitorScoreSource = (typeof MONITOR_SCORE_SOURCES)[number];

/**
 * How the fix arrives (§4.6 step 9): a pending update installs it (`applyUpdates`); not in the distro's archive yet
 * (`notInArchive`); only through Ubuntu Pro (`proOnly`, a `+esm` fix); the Project's lockfile already has it, so a
 * deploy fixes it (`deploy`); no fixed version is known (null).
 */
export const MONITOR_FIX_ROUTES = ['applyUpdates', 'notInArchive', 'proOnly', 'deploy'] as const;
export type MonitorFixRoute = (typeof MONITOR_FIX_ROUTES)[number];

/** `fixed`: gone from the last scan, kept 90 days as "fixed on <date>"; `ignored`: ignored by the user or the team. */
export const MONITOR_FINDING_STATUSES = ['open', 'fixed', 'ignored'] as const;
export type MonitorFindingStatus = (typeof MONITOR_FINDING_STATUSES)[number];
export const MonitorFindingStatusSchema = z.enum(MONITOR_FINDING_STATUSES);

/** An ignore (MON-24): on this computer, or for the team through the project file's `monitor.ignore`. */
export interface MonitorIgnore {
  reason: string;
  until: string | null;
  team: boolean;
  at: string;
}

export const MONITOR_IGNORE_REASON_MAX = 500;
export const MONITOR_ALIASES_MAX = 20;
export const MONITOR_REFERENCES_MAX = 5;
export const MONITOR_VULN_SUMMARY_MAX = 300;
export const MONITOR_VULN_DETAILS_BYTES = 32 * 1024;
export const MONITOR_VULNS_PAGE_MAX = 200;

/** An OSV or alias id: `GHSA-…`, `CVE-2026-1234`, `USN-7012-1`, `DSA-5786-1`, `RUSTSEC-…`. */
export const MonitorVulnIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/);

/** A reference to open in the system browser: https only. */
export const MonitorReferenceSchema = z
  .string()
  .max(2048)
  .refine((url) => {
    try {
      return new URL(url).protocol === 'https:' && !hasControl(url);
    } catch {
      return false;
    }
  }, 'An https URL');

export interface MonitorVulnFinding {
  findingId: string;
  primaryId: string; // the CVE id when there is one, else OSV's
  aliases: string[];
  summary: string; // plain text, from OSV's summary
  severity: MonitorVulnSeverity;
  /** The CVSS base score, when a vector was computed, even where the distro's rating set `severity`. */
  score: number | null;
  scoreSource: MonitorScoreSource | null;
  package: MonitorPackage;
  scope: MonitorScope;
  location: MonitorLocation;
  fixedVersion: string | null;
  /** OS packages: whether a pending update already installs the fix; null for dependencies or no fix. */
  fixOnServer: boolean | null;
  fixRoute: MonitorFixRoute | null;
  references: string[];
  status: MonitorFindingStatus;
  ignore: MonitorIgnore | null;
  firstSeenAt: string;
  fixedAt: string | null;
}

/** A finding's page: OSV's details (plain text) and the record's dates. */
export interface MonitorVulnDetail extends MonitorVulnFinding {
  details: string | null;
  publishedAt: string | null;
  modifiedAt: string | null;
}

/** Why a finding is ignored: plain text, no control characters. */
export const MonitorIgnoreReasonSchema = z
  .string()
  .min(1)
  .max(MONITOR_IGNORE_REASON_MAX)
  .refine((reason) => !hasControl(reason), 'No control characters');

export const MonitorIgnoreSchema = z.object({
  reason: MonitorIgnoreReasonSchema,
  until: MonitorTimeSchema.nullable(),
  team: z.boolean(),
  at: MonitorTimeSchema,
});

export const MonitorVulnFindingSchema = z.object({
  findingId: MonitorIdSchema,
  primaryId: MonitorVulnIdSchema,
  aliases: z.array(MonitorVulnIdSchema).max(MONITOR_ALIASES_MAX),
  summary: z.string().max(MONITOR_VULN_SUMMARY_MAX),
  severity: MonitorVulnSeveritySchema,
  score: z.number().min(0).max(10).nullable(),
  scoreSource: z.enum(MONITOR_SCORE_SOURCES).nullable(),
  package: MonitorPackageSchema,
  scope: MonitorScopeSchema,
  location: MonitorLocationSchema,
  fixedVersion: z.string().min(1).max(128).nullable(),
  fixOnServer: z.boolean().nullable(),
  fixRoute: z.enum(MONITOR_FIX_ROUTES).nullable(),
  references: z.array(MonitorReferenceSchema).max(MONITOR_REFERENCES_MAX),
  status: MonitorFindingStatusSchema,
  ignore: MonitorIgnoreSchema.nullable(),
  firstSeenAt: MonitorTimeSchema,
  fixedAt: MonitorTimeSchema.nullable(),
});

export const MonitorVulnDetailSchema = MonitorVulnFindingSchema.extend({
  details: utf8Text(MONITOR_VULN_DETAILS_BYTES, 'A vulnerability’s details').nullable(),
  publishedAt: MonitorTimeSchema.nullable(),
  modifiedAt: MonitorTimeSchema.nullable(),
});

/** Open findings by severity, ignored ones left out. */
export interface MonitorVulnCounts {
  critical: number;
  high: number;
  medium: number;
  low: number;
  unknown: number;
}

const count = z.number().int().nonnegative();

export const MonitorVulnCountsSchema = z.object({
  critical: count,
  high: count,
  medium: count,
  low: count,
  unknown: count,
});
