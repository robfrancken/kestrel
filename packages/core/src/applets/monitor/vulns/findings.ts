import { createHash } from 'node:crypto';

import {
  MONITOR_REFERENCES_MAX,
  MONITOR_VULN_DETAILS_BYTES,
  MONITOR_VULN_SUMMARY_MAX,
  type MonitorFixRoute,
  type MonitorLocation,
  type MonitorPackage,
  type MonitorScope,
  type MonitorVulnDetail,
} from '@suite/contracts';

import { cutUtf8 } from '#core/util/utf8';
import { compareVersions } from '../versions/ecosystems';
import type { Vulnerability } from './dedupe';
import type { Rating } from './severity';

// Monitor applet design §4.6 steps 8–9: one finding per (vulnerability, package, installed version, location), with
// OSV's text made plain and bounded, its https links only, and whether the fix is within reach: for an OS package, a
// pending update whose candidate is at or above the fixed version ("Apply updates fixes it"), else not in the archive
// yet, or Ubuntu Pro only for a `+esm` fix; for a dependency, the linked Project's lockfile already at a fixed version
// ("deploy to fix"). OSV's text is shown as text, never as Markdown or HTML, and never reaches a notification, a log
// or an error.

/** A package as the inventory found it (WP 16.10), and where. A private one is listed, never sent (§4.6 step 2). */
export interface ScannedPackage {
  package: MonitorPackage;
  scope: MonitorScope;
  location: MonitorLocation;
  private: boolean;
}

/** What tells whether a fix is within reach, from the scan of the same target. */
export interface FixFacts {
  /** The server's pending updates: candidate version by binary package name. */
  pending?: ReadonlyMap<string, string>;
  /** The same by source package, for a distro whose records don't name the fixing binaries (Debian). */
  pendingBySource?: ReadonlyMap<string, string>;
  /** The linked Project's lockfile versions, by `projectKey`. */
  projectVersions?: ReadonlyMap<string, string>;
}

/** A finding as a scan found it: what the diff and the ignores add (status, ignore, first seen, fixed at) aside. */
export type FoundVuln = Omit<MonitorVulnDetail, 'status' | 'ignore' | 'firstSeenAt' | 'fixedAt'>;

export const projectKey = (ecosystem: string, name: string): string => JSON.stringify([ecosystem, name]);

/** A package in one place: the inventory's row and its findings meet on it (WP 16.10's list counts them). */
export function placeKey(pkg: MonitorPackage, location: MonitorLocation): string {
  const where =
    location.kind === 'os'
      ? ['os']
      : [
          location.kind,
          location.kind === 'release' ? location.app : location.projectId,
          location.file,
          location.dev,
        ];
  return JSON.stringify([pkg.ecosystem, pkg.name, pkg.version, ...where]);
}

/** Stable across scans for the same vulnerability, package, version and place. */
export function findingIdOf(
  primaryId: string,
  scanned: Pick<ScannedPackage, 'package' | 'location'>,
): string {
  const { ecosystem, name, version } = scanned.package;
  const key = JSON.stringify([primaryId, ecosystem, name, version, scanned.location]);
  return `v_${createHash('sha256').update(key).digest('base64url').slice(0, 32)}`;
}

/** A control but newline and tab, or a character that reorders text (U+202A–U+202E, U+2066–U+2069). */
function unsafe(char: string): boolean {
  const code = char.charCodeAt(0);
  return (
    (code < 0x20 && char !== '\n' && char !== '\t') ||
    code === 0x7f ||
    (code >= 0x202a && code <= 0x202e) ||
    (code >= 0x2066 && code <= 0x2069)
  );
}

/** OSV text as plain text: unsafe characters out, at most `maxBytes`; one line for a summary. */
export function plainText(text: string, maxBytes: number, oneLine: boolean): string {
  const clean = [...text].filter((char) => !unsafe(char)).join('');
  return cutUtf8(oneLine ? clean.replace(/\s+/g, ' ').trim() : clean.trim(), maxBytes);
}

/** The first summary, else the first line of the first details, at most MONITOR_VULN_SUMMARY_MAX characters. */
function summaryOf(vulnerability: Vulnerability): string {
  const records = vulnerability.matches.map((match) => match.record);
  const text =
    records.find((record) => record.summary?.trim())?.summary ??
    records
      .find((record) => record.details?.trim())
      ?.details?.trim()
      .split('\n')[0] ??
    '';
  const line = plainText(text, MONITOR_VULN_SUMMARY_MAX * 4, true);
  return line.length <= MONITOR_VULN_SUMMARY_MAX ? line : `${line.slice(0, MONITOR_VULN_SUMMARY_MAX - 1)}…`;
}

/** https links only, advisories first, each once, at most MONITOR_REFERENCES_MAX. */
function referencesOf(vulnerability: Vulnerability): string[] {
  const all = vulnerability.matches.flatMap((match) => match.record.references ?? []);
  const sorted = [...all.filter((r) => r.type === 'ADVISORY'), ...all.filter((r) => r.type !== 'ADVISORY')];
  const links: string[] = [];
  for (const { url } of sorted) {
    try {
      const parsed = new URL(url);
      if (
        parsed.protocol === 'https:' &&
        parsed.username === '' &&
        parsed.password === '' &&
        !links.includes(parsed.href)
      )
        links.push(parsed.href);
    } catch {
      // Not a URL.
    }
    if (links.length === MONITOR_REFERENCES_MAX) break;
  }
  return links;
}

/** The earliest fixed version the records name; null when none does. */
function fixedVersionOf(ecosystem: string, vulnerability: Vulnerability): string | null {
  const fixes = vulnerability.matches.flatMap((match) =>
    match.fixedVersion === null ? [] : [match.fixedVersion],
  );
  return fixes.reduce<string | null>(
    (low, fixed) => (low === null || (compareVersions(ecosystem, fixed, low) ?? 0) < 0 ? fixed : low),
    null,
  );
}

const atLeast = (ecosystem: string, candidate: string | undefined, fixed: string): boolean =>
  candidate !== undefined && (compareVersions(ecosystem, candidate, fixed) ?? -1) >= 0;

/** Whether the fix is within reach, and how (§4.6 step 9). */
export function fixOf(
  scanned: ScannedPackage,
  fixedVersion: string | null,
  binaries: readonly { name: string; version: string }[],
  facts: FixFacts,
): { fixOnServer: boolean | null; fixRoute: MonitorFixRoute | null } {
  if (fixedVersion === null) return { fixOnServer: null, fixRoute: null };
  const { ecosystem, name } = scanned.package;
  if (scanned.scope === 'os') {
    const pending =
      binaries.length > 0
        ? binaries.some((binary) => atLeast(ecosystem, facts.pending?.get(binary.name), binary.version))
        : atLeast(ecosystem, facts.pendingBySource?.get(name), fixedVersion);
    if (pending) return { fixOnServer: true, fixRoute: 'applyUpdates' };
    return { fixOnServer: false, fixRoute: fixedVersion.includes('+esm') ? 'proOnly' : 'notInArchive' };
  }
  if (scanned.scope === 'project') return { fixOnServer: null, fixRoute: null };
  const inProject = facts.projectVersions?.get(projectKey(ecosystem, name));
  return { fixOnServer: null, fixRoute: atLeast(ecosystem, inProject, fixedVersion) ? 'deploy' : null };
}

/** The finding for one vulnerability of one scanned package. */
export function buildFinding(
  scanned: ScannedPackage,
  vulnerability: Vulnerability,
  rating: Rating,
  facts: FixFacts,
): FoundVuln {
  const fixedVersion = fixedVersionOf(scanned.package.ecosystem, vulnerability);
  const binaries = vulnerability.matches.flatMap((match) => match.fixedBinaries);
  const first = vulnerability.matches[0]?.record;
  const details = vulnerability.matches.map((match) => match.record.details).find((text) => text?.trim());
  return {
    findingId: findingIdOf(vulnerability.primaryId, scanned),
    primaryId: vulnerability.primaryId,
    aliases: vulnerability.aliases,
    summary: summaryOf(vulnerability),
    ...rating,
    package: { ...scanned.package },
    scope: scanned.scope,
    location: scanned.location,
    fixedVersion: fixedVersion === null ? null : fixedVersion.slice(0, 128),
    ...fixOf(scanned, fixedVersion, binaries, facts),
    references: referencesOf(vulnerability),
    details: details === undefined ? null : plainText(details, MONITOR_VULN_DETAILS_BYTES, false),
    publishedAt: first?.published ?? null,
    modifiedAt: first?.modified ?? null,
  };
}
