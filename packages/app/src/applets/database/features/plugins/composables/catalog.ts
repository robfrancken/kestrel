import type {
  ConformanceSummary,
  InstalledPlugin,
  PluginClaims,
  PluginListing,
  PluginVersionListing,
} from '@suite/contracts';

// The Drivers page's rows (WP 5.2 plan §3.9): each driver the registry lists or this computer has, joined by id, and
// what a row shows of it. Pure, so the section and its tests share it.

export interface DriverRow {
  id: string;
  name: string;
  installed: InstalledPlugin | null;
  listing: PluginListing | null;
}

/** Every listed or installed driver once, by name. */
export function driverRows(
  installed: readonly InstalledPlugin[],
  listings: readonly PluginListing[],
): DriverRow[] {
  const rows = new Map<string, DriverRow>(
    listings.map((listing) => [listing.id, { id: listing.id, name: listing.name, installed: null, listing }]),
  );
  for (const plugin of installed)
    rows.set(plugin.id, {
      id: plugin.id,
      name: plugin.name,
      installed: plugin,
      listing: rows.get(plugin.id)?.listing ?? null,
    });
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** The newest listed version (the list gives them newest first). */
export const newestVersion = (row: DriverRow): PluginVersionListing | null =>
  row.listing?.versions[0] ?? null;

/** What the driver claims: the installed version's, else the newest listed one's. */
export const claimsOf = (row: DriverRow): PluginClaims | null =>
  row.installed?.claims ?? newestVersion(row)?.claims ?? null;

/** The conformance summary a row's chip reads: the installed version's, else the newest listed one's. */
export const rowConformance = (row: DriverRow): ConformanceSummary | null =>
  row.installed ? row.installed.conformance : (newestVersion(row)?.conformance ?? null);

/** Whether every word of `query` is in the driver's name, id, engines or description. */
export function matchesQuery(row: DriverRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const engines = claimsOf(row)?.engines ?? [];
  const haystack = [
    row.name,
    row.id,
    row.listing?.description ?? '',
    ...engines.flatMap((e) => [e.engine, e.displayName]),
  ]
    .join(' ')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

export type Conformance =
  { kind: 'passed' } | { kind: 'failed'; count: number; groups: string[] } | { kind: 'none' };

/** A summary as the chip reads it: passed, how many checks failed and in which groups, or not checked. */
export function conformanceOf(summary: ConformanceSummary | null): Conformance {
  if (summary === null) return { kind: 'none' };
  const failed = Object.values(summary.engines).flatMap((engine) => engine.failed);
  if (failed.length === 0) return { kind: 'passed' };
  return { kind: 'failed', count: failed.length, groups: [...new Set(failed.map((f) => f.group))] };
}

/**
 * Which actions a row offers (§3.5, §3.9). A driver not installed can be installed when its newest version is
 * installable here; an installed one is never installed again (going back is only Roll back, and an update is its own
 * action). A revoked driver offers Uninstall only.
 */
export function actionsOf(row: DriverRow): {
  install: PluginVersionListing | null;
  update: string | null;
  rollback: string | null;
  uninstall: boolean;
} {
  const { installed } = row;
  if (installed === null) {
    const newest = newestVersion(row);
    return {
      install: newest?.installable.ok ? newest : null,
      update: null,
      rollback: null,
      uninstall: false,
    };
  }
  if (installed.unavailable?.reason === 'revoked')
    return { install: null, update: null, rollback: null, uninstall: true };
  return {
    install: null,
    update: installed.status === 'ready' ? installed.update : null,
    rollback: installed.previousVersion,
    uninstall: true,
  };
}

/** Whether `url` is one the contract allows a listing to link to: a GitHub page. */
export const isGithubUrl = (url: string): boolean => url.startsWith('https://github.com/');

const MIB = 1024 * 1024;
/** A byte count in KB or MB, the way the user's region writes numbers. */
export function formatSize(bytes: number): string {
  const [unit, value] =
    bytes >= MIB ? (['megabyte', bytes / MIB] as const) : (['kilobyte', bytes / 1024] as const);
  return new Intl.NumberFormat(undefined, { style: 'unit', unit, maximumFractionDigits: 1 }).format(value);
}
