import {
  MonitorPackageSchema,
  type MonitorInventoryFileState,
  type MonitorInventoryFormat,
  type MonitorPackage,
  type MonitorScope,
} from '@suite/contracts';

// Monitor applet design §4.6 step 1 and MON-21 (WP 16.10): what the inventory reads, from a Server's OS and each app's
// live release, or from the local Project, and the packages each file lists. Every package is checked against the
// contract's MonitorPackageSchema before it is kept: a fixed set of ecosystems, a name of at most 214 characters and a
// version of at most 128, no control characters. Whether a package is private is decided after (private.ts): here a
// file only says whether it names a source other than its ecosystem's public registry.

/** A package a file lists. */
export interface FoundPackage extends MonitorPackage {
  dev: boolean;
  /** The file names a source other than the ecosystem's public registry (§4.6 step 2): it is never sent. */
  privateSource: boolean;
}

/** One file the inventory read: the OS's package database (`file` null) or a lockfile, relative to its folder. */
export interface InventoryFile {
  scope: Exclude<MonitorScope, 'project'>;
  format: MonitorInventoryFormat;
  file: string | null;
  state: MonitorInventoryFileState;
  packages: FoundPackage[];
}

export type LockfileFormat = Exclude<MonitorInventoryFormat, 'dpkg' | 'rpm'>;

/**
 * The lockfiles read in a live release or a Project, in MON-21's order, each at this path in the folder. Composer's
 * `installed.json` lists exactly what is installed, so `composer.lock` is read only without it. requirements files are
 * found by REQUIREMENTS_FILE. `.env`, `.npmrc` and `auth.json` are never read: they can hold tokens.
 */
export const LOCKFILES: readonly { file: string; format: LockfileFormat; scope: 'backend' | 'frontend' }[] = [
  { file: 'vendor/composer/installed.json', format: 'composerInstalled', scope: 'backend' },
  { file: 'composer.lock', format: 'composerLock', scope: 'backend' },
  { file: 'package-lock.json', format: 'packageLock', scope: 'frontend' },
  { file: 'pnpm-lock.yaml', format: 'pnpmLock', scope: 'frontend' },
  { file: 'yarn.lock', format: 'yarnLock', scope: 'frontend' },
  { file: 'poetry.lock', format: 'poetryLock', scope: 'backend' },
  { file: 'Pipfile.lock', format: 'pipfileLock', scope: 'backend' },
  { file: 'Gemfile.lock', format: 'gemfileLock', scope: 'backend' },
  { file: 'go.mod', format: 'goMod', scope: 'backend' },
  { file: 'Cargo.lock', format: 'cargoLock', scope: 'backend' },
];

/** A pinned requirements file at the folder's top (`requirements.txt`, `requirements-dev.txt`), by its name alone. */
export const REQUIREMENTS_FILE = /^requirements[A-Za-z0-9._-]{0,64}\.txt$/;
/** At most this many requirements files a folder. */
export const REQUIREMENTS_MAX = 8;
/** A file over this is `tooLarge`, and not read (§4.6 step 1). */
export const INVENTORY_FILE_MAX_BYTES = 16 * 1024 * 1024;
/** At most this many packages a file; a lockfile within 16 MiB lists far fewer. */
export const INVENTORY_PACKAGES_MAX = 50_000;

/**
 * The lockfiles to read among the names a folder holds, in MON-21's order (requirements files after Pipfile.lock, by
 * name): composer.lock only without installed.json.
 */
export function lockfilesIn(present: ReadonlySet<string>): { file: string; format: LockfileFormat }[] {
  const named = LOCKFILES.filter(
    ({ file }) => present.has(file) && !(file === 'composer.lock' && present.has(LOCKFILES[0]!.file)),
  ).map(({ file, format }) => ({ file, format }));
  const requirements = [...present]
    .filter((name) => REQUIREMENTS_FILE.test(name))
    .sort()
    .slice(0, REQUIREMENTS_MAX)
    .map((file) => ({ file, format: 'requirements' as const }));
  const at = named.findIndex(({ format }) => order(format) > order('requirements'));
  return at === -1
    ? [...named, ...requirements]
    : [...named.slice(0, at), ...requirements, ...named.slice(at)];
}

const ORDER: readonly LockfileFormat[] = [
  'composerInstalled',
  'composerLock',
  'packageLock',
  'pnpmLock',
  'yarnLock',
  'poetryLock',
  'pipfileLock',
  'requirements',
  'gemfileLock',
  'goMod',
  'cargoLock',
];
const order = (format: LockfileFormat): number => ORDER.indexOf(format);

/** The scope of a lockfile's packages. */
export const scopeOf = (format: LockfileFormat): 'backend' | 'frontend' =>
  LOCKFILES.find((lockfile) => lockfile.format === format)?.scope ?? 'backend';

/**
 * A version that is a URL (a git or tarball dependency's, `git+https://user:token@host/x.git#sha`) without its user,
 * password and query, which can hold a token: the inventory is shown in windows. Null for one that won't parse.
 */
export function withoutCredentials(version: string): string | null {
  if (!/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(version) && !version.includes('@')) return version;
  try {
    const url = new URL(version);
    url.username = '';
    url.password = '';
    url.search = '';
    return url.href;
  } catch {
    return null;
  }
}

/**
 * The packages kept from what a parser found: each checked against the contract's schema, a URL version without its
 * credentials, one per name and version (dev only when every mention is, private when any is), at most
 * INVENTORY_PACKAGES_MAX, sorted by name.
 */
export function keep(found: Iterable<FoundPackage>): FoundPackage[] {
  const kept = new Map<string, FoundPackage>();
  for (const { version, ...rest } of found) {
    const safe = withoutCredentials(version);
    if (safe === null) continue;
    const candidate = { ...rest, version: safe };
    const checked = MonitorPackageSchema.safeParse(candidate);
    if (!checked.success) continue;
    const key = `${candidate.name}\u0000${candidate.version}`;
    const before = kept.get(key);
    if (before) {
      before.dev &&= candidate.dev;
      before.privateSource ||= candidate.privateSource;
    } else if (kept.size < INVENTORY_PACKAGES_MAX)
      kept.set(key, { ...checked.data, dev: candidate.dev, privateSource: candidate.privateSource });
  }
  return [...kept.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}
