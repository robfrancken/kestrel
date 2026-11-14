import type { MonitorPackage } from '@suite/contracts';

import { compareVersions } from '../versions/ecosystems';
import { fixedBinaries, type OsvAffected, type OsvEvent, type OsvRecord } from './osv/schema';
import { coversEcosystem } from './streams';

// Monitor applet design §4.6 step 6: OSV already matched the version (through its API), so the core re-checks that an
// affected entry names the package, then finds the fixed version: the first `fixed` event above the installed version,
// in the ecosystem's own order. Offline, nothing matched it yet: a version is affected when the entry lists it, or
// when its ranges' events put it between an `introduced` and the next `fixed` (or at most a `last_affected`), as the
// OSV schema's evaluation says. Only ECOSYSTEM and SEMVER ranges are read: a GIT range names commits, not versions.
// Withdrawn records match nothing. When versions can't be ordered (an ecosystem without an order here, a version that
// isn't one), nothing is guessed.

export interface Match {
  record: OsvRecord;
  affected: OsvAffected;
  /** The first fixed version above the installed one; null when there is none, or it can't be told. */
  fixedVersion: string | null;
  /** The binaries that fix it, with their versions (Ubuntu's records): what a pending update is checked against. */
  fixedBinaries: { name: string; version: string }[];
}

const VERSION_RANGES = new Set(['ECOSYSTEM', 'SEMVER']);

/** The entries of `record` that name the package in its ecosystem. */
const entriesFor = (record: OsvRecord, pkg: MonitorPackage): OsvAffected[] =>
  (record.affected ?? []).filter(
    (entry) =>
      entry.package !== undefined &&
      coversEcosystem(entry.package.ecosystem, pkg.ecosystem) &&
      entry.package.name === pkg.name,
  );

const eventsOf = (entry: OsvAffected): OsvEvent[] =>
  (entry.ranges ?? []).filter((range) => VERSION_RANGES.has(range.type)).flatMap((range) => range.events);

/** The smallest `fixed` above `installed`; the only one when the order is unknown. */
function firstFixedAbove(pkg: MonitorPackage, entry: OsvAffected): string | null {
  const fixes = [
    ...new Set(eventsOf(entry).flatMap((event) => (event.fixed === undefined ? [] : [event.fixed]))),
  ];
  const above = fixes.filter((fixed) => compareVersions(pkg.ecosystem, fixed, pkg.version) === 1);
  if (above.length === 0)
    return fixes.length === 1 && compareVersions(pkg.ecosystem, fixes[0]!, pkg.version) === null
      ? fixes[0]!
      : null;
  return above.reduce((low, fixed) => ((compareVersions(pkg.ecosystem, fixed, low) ?? 0) < 0 ? fixed : low));
}

/** Whether one range's events put `version` inside it (the OSV schema's evaluation); null when it can't be ordered. */
function inRange(ecosystem: string, version: string, events: readonly OsvEvent[]): boolean | null {
  const at = (event: OsvEvent): string =>
    event.introduced ?? event.fixed ?? event.last_affected ?? event.limit ?? '';
  const order = (a: string, b: string): number | null =>
    a === '0' ? (b === '0' ? 0 : -1) : b === '0' ? 1 : compareVersions(ecosystem, a, b);
  const known = events.filter((event) => event.limit === undefined);
  let unordered = false;
  const sorted = [...known].sort((a, b) => {
    const result = order(at(a), at(b));
    if (result === null) unordered = true;
    return result ?? 0;
  });
  let affected = false;
  for (const event of sorted) {
    const compared = order(version, at(event));
    if (compared === null) return null;
    if (event.introduced !== undefined && compared >= 0) affected = true;
    else if (event.fixed !== undefined && compared >= 0) affected = false;
    else if (event.last_affected !== undefined && compared > 0) affected = false;
  }
  return unordered ? null : affected;
}

/** Whether `entry` says `version` is affected: listed, or inside a range. */
export function entryAffects(entry: OsvAffected, pkg: MonitorPackage): boolean {
  if (entry.versions?.includes(pkg.version)) return true;
  return (entry.ranges ?? [])
    .filter((range) => VERSION_RANGES.has(range.type))
    .some((range) => inRange(pkg.ecosystem, pkg.version, range.events) === true);
}

/**
 * The record's match for `pkg`: the entry that names it and covers its version, and the fix. Through the API, OSV
 * already said the version is affected, so an entry whose ranges can't be ordered here still counts; offline, only an
 * entry that covers the version does. Null for a withdrawn record, or one that doesn't name the package.
 */
export function matchRecord(record: OsvRecord, pkg: MonitorPackage, offline: boolean): Match | null {
  if (record.withdrawn !== undefined) return null;
  // A record can name the package in several entries (one per release line): the one covering the installed version.
  const entries = entriesFor(record, pkg);
  const entry =
    entries.find((candidate) => entryAffects(candidate, pkg)) ?? (offline ? undefined : entries[0]);
  if (!entry) return null;
  return {
    record,
    affected: entry,
    fixedVersion: firstFixedAbove(pkg, entry),
    fixedBinaries: fixedBinaries(entry),
  };
}
