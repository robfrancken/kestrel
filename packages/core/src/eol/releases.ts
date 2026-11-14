import type { MonitorEolProduct } from '@suite/contracts';

// End of life (monitor applet design §4.7): a product's releases as endoflife.date lists them, and how an installed
// version finds its release. Shared core, so {applet.sites} can mark local runtimes the same way later.

/** One release of a product (`8.3`, `24.04`), its dates as endoflife.date gives them (`YYYY-MM-DD`). */
export interface EolRelease {
  name: string;
  isEol: boolean | null;
  eolFrom: string | null;
  isEoas: boolean | null;
  eoasFrom: string | null;
  /** The release's latest patch (`8.3.27`). */
  latest: string | null;
}

/** A dotted version of up to four numbers (`8.3.14`, `24.04`): what every read keeps and every judgment compares. */
export const EOL_VERSION = /^\d{1,6}(?:\.\d{1,6}){0,3}$/;

/** The OS releases' products, by os-release's ID. */
export const EOL_OS_PRODUCTS: Readonly<Record<string, MonitorEolProduct>> = {
  ubuntu: 'ubuntu',
  debian: 'debian',
  almalinux: 'almalinux',
  rocky: 'rocky-linux',
};

export const isOsProduct = (product: MonitorEolProduct): boolean =>
  Object.values(EOL_OS_PRODUCTS).includes(product);

const parts = (version: string): number[] => version.split('.').map(Number);

/** Compares two dotted versions by number: `8.3.9` is before `8.3.14`; a missing part counts as 0. */
export function compareVersions(a: string, b: string): number {
  const left = parts(a);
  const right = parts(b);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const diff = (left[i] ?? 0) - (right[i] ?? 0);
    if (diff !== 0) return Math.sign(diff);
  }
  return 0;
}

/**
 * The release `version` belongs to: the one whose name is the longest leading run of its parts (`10.11.8` is
 * MariaDB's `10.11`, never `10.1`; `16.4` is PostgreSQL's `16`; `9.6.24` its `9.6`), or null.
 */
export function releaseOf(releases: readonly EolRelease[], version: string): EolRelease | null {
  const installed = parts(version);
  let found: EolRelease | null = null;
  let length = 0;
  for (const release of releases) {
    const name = parts(release.name);
    if (name.length <= length || name.length > installed.length) continue;
    if (name.every((part, i) => part === installed[i])) {
      found = release;
      length = name.length;
    }
  }
  return found;
}
