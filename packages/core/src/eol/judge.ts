import { MONITOR_EOL_PRODUCTS, type MonitorEolItem, type MonitorEolStatus } from '@suite/contracts';

import type { EolData } from './feed';
import type { ProjectRuntime } from './project';
import type { InstalledProduct } from './read';
import { compareVersions, isOsProduct, releaseOf, type EolRelease } from './releases';

// The judgment (monitor applet design §4.7, MON-25). A distro build follows the OS release's support: its own
// upstream's dates don't apply, since the distro backports fixes into the version it shipped. A PPA's, NodeSource's,
// nginx.org's or another upstream build, or one on PATH that no package installed, follows upstream's dates, and only
// it can be behind upstream's latest patch (distro versions differ by design). Past the end of life is high; within
// 90 days, info. Without data (the setting off, or nothing fetched yet), or a release the data doesn't list, the
// status is unknown and nothing has dates.

const DAY = 86_400_000;
export const EOL_SOON_MS = 90 * DAY;

const at = (date: string | null): number | null => (date === null ? null : Date.parse(`${date}T00:00:00Z`));
const time = (date: string | null): string | null => (date === null ? null : `${date}T00:00:00.000Z`);

/** A release's status on `now`: the dates first, the flags when a date is missing. */
export function eolStatus(release: EolRelease, now: number): Exclude<MonitorEolStatus, 'unknown'> {
  const eol = at(release.eolFrom);
  if (eol === null ? release.isEol === true : eol <= now) return 'ended';
  if (eol !== null && eol - now <= EOL_SOON_MS) return 'endingSoon';
  const eoas = at(release.eoasFrom);
  if (eoas === null ? release.isEoas === true : eoas <= now) return 'securityOnly';
  return 'supported';
}

const SEVERITY: Partial<Record<MonitorEolStatus, MonitorEolItem['severity']>> = {
  ended: 'high',
  endingSoon: 'info',
};

/** One installed product, judged against `data` on `now`; `os` is the release the server runs. */
export function judgeEol(
  item: InstalledProduct,
  os: InstalledProduct | null,
  data: EolData | null,
  now: number,
  where: MonitorEolItem['where'],
): MonitorEolItem {
  const releasesOf = (product: InstalledProduct['product']): EolRelease[] => data?.products[product] ?? [];
  const own = releaseOf(releasesOf(item.product), item.version);
  const follows =
    isOsProduct(item.product) || item.origin === 'distro' || item.origin === 'distroUniverse'
      ? 'os'
      : 'upstream';
  const governing =
    follows === 'upstream' || isOsProduct(item.product)
      ? own
      : os && releaseOf(releasesOf(os.product), os.version);
  const status = governing ? eolStatus(governing, now) : 'unknown';
  const latest = own?.latest ?? null;
  const behind =
    follows === 'upstream' && latest !== null && compareVersions(item.version, latest) < 0 ? latest : null;
  return {
    product: item.product,
    version: item.version,
    release: own?.name ?? null,
    origin: item.origin,
    follows,
    status,
    eolFrom: time(governing?.eolFrom ?? null),
    eoasFrom: time(governing?.eoasFrom ?? null),
    latest: behind,
    severity: SEVERITY[status] ?? null,
    where,
  };
}

const rank = (item: InstalledProduct): number => MONITOR_EOL_PRODUCTS.indexOf(item.product);
/** Each product in the contract's order, newest first. */
const inOrder = <T extends InstalledProduct>(items: readonly T[]): T[] =>
  [...items].sort((a, b) => rank(a) - rank(b) || compareVersions(b.version, a.version));

/**
 * A server's products, judged: the OS release first, then each product in the contract's order, newest first. Its
 * Laravel comes from the live releases' inventory, as an upstream build.
 */
export function judgeServer(
  read: { os: InstalledProduct | null; installed: readonly InstalledProduct[] },
  data: EolData | null,
  now: number,
): MonitorEolItem[] {
  return [...(read.os ? [read.os] : []), ...inOrder(read.installed)].map((item) =>
    judgeEol(item, read.os, data, now, { kind: 'server' }),
  );
}

/**
 * A local Project's runtimes and its Laravel, judged in the contract's order. Each follows upstream (no OS release
 * is involved), and only a pinned patch can be behind the latest one: a constraint's floor (8.2 of `^8.2`) names a
 * release, not what runs.
 */
export function judgeProject(
  projectId: string,
  items: readonly ProjectRuntime[],
  data: EolData | null,
  now: number,
): MonitorEolItem[] {
  return inOrder(items).map((item) => {
    const judged = judgeEol(item, null, data, now, { kind: 'project', projectId });
    return item.exact ? judged : { ...judged, latest: null };
  });
}
