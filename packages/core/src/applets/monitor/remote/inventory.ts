import { aptOrigin, installedSources, releaseFields } from '#core/eol/origin';
import { parseDpkg, parseRpm, type OsEcosystem } from '../inventory/os';
import { lockfileOf, unreadLockfile } from '../inventory/parse';
import {
  INVENTORY_FILE_MAX_BYTES,
  LOCKFILES,
  lockfilesIn,
  REQUIREMENTS_FILE,
  type InventoryFile,
  type LockfileFormat,
} from '../inventory/types';
import { count, type Framed } from '#core/servers/frame';

// The inventory's reads parsed (monitor applet design §4.6 step 1, WP 16.10): mon_inventory's OS packages and the
// lockfiles each live release holds, then each lockfile mon_lockfile sent as base64. A file name or an app index the
// core didn't ask about is dropped; a size over 16 MiB is `tooLarge` and never read.

/** A lockfile the list found, with its size: to read when `ok`. */
export interface FoundLockfile {
  app: number;
  file: string;
  format: LockfileFormat;
  state: 'ok' | 'unreadable' | 'tooLarge';
  bytes: number;
}

/**
 * At most this many lockfile bytes a scan reads from a Server, in the list's order: the files after are `tooLarge`
 * too, so many apps with big lockfiles can't make a scan move gigabytes.
 */
export const INVENTORY_SCAN_MAX_BYTES = 64 * 1024 * 1024;

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const formatOf = (file: string): LockfileFormat | null =>
  REQUIREMENTS_FILE.test(file)
    ? 'requirements'
    : (LOCKFILES.find((lockfile) => lockfile.file === file)?.format ?? null);

/** The OS's packages from the list, or null where they aren't read; `unreadable` when the tool failed. */
/**
 * Whether each installed binary package came from the distro's official archives (or Ubuntu Pro's), from the
 * installed version's sources and their Release fields (eol/origin.ts reads them for end of life the same way).
 */
function officialOf(framed: Framed): (binary: string) => boolean {
  const sources = installedSources(framed.lines('pol'));
  const releases = new Map(
    framed.lines('rel').map((line) => {
      const tab = line.indexOf('\t');
      return [line.slice(0, Math.max(tab, 0)), releaseFields(line.slice(tab + 1))] as const;
    }),
  );
  return (binary) => {
    const origin = aptOrigin(sources.get(binary) ?? [], releases);
    return origin === 'distro' || origin === 'distroUniverse';
  };
}

export function parseOsPackages(framed: Framed, ecosystem: OsEcosystem | null): InventoryFile | null {
  if (ecosystem === null) return null;
  const file = { scope: 'os' as const, format: ecosystem.family, file: null };
  if (framed.value('pkg.exit') !== '0') return { ...file, state: 'unreadable', packages: [] };
  const lines = framed.lines('pkg');
  const packages =
    ecosystem.family === 'dpkg'
      ? parseDpkg(lines, ecosystem, officialOf(framed))
      : parseRpm(lines, ecosystem);
  return { ...file, state: 'ok', packages };
}

/** The lockfiles each of `apps` live releases holds, in MON-21's order: composer.lock only without installed.json. */
export function parseLockfileList(framed: Framed, apps: number): FoundLockfile[] {
  const byApp = new Map<number, Map<string, FoundLockfile>>();
  for (const [index = '', file = '', state = '', size = ''] of framed.rows('lock')) {
    const app = count(index, apps - 1);
    const format = formatOf(file);
    if (app === null || format === null) continue;
    const bytes = count(size);
    const found: FoundLockfile = {
      app,
      file,
      format,
      bytes: bytes ?? 0,
      state:
        state !== 'ok' || bytes === null
          ? 'unreadable'
          : bytes > INVENTORY_FILE_MAX_BYTES
            ? 'tooLarge'
            : 'ok',
    };
    const files = byApp.get(app) ?? new Map<string, FoundLockfile>();
    files.set(file, found);
    byApp.set(app, files);
  }
  let left = INVENTORY_SCAN_MAX_BYTES;
  return [...byApp.keys()]
    .sort((a, b) => a - b)
    .flatMap((app) => {
      const files = byApp.get(app)!;
      return lockfilesIn(new Set(files.keys())).map(({ file }) => files.get(file)!);
    })
    .map((found) => {
      if (found.state !== 'ok') return found;
      if (found.bytes > left) return { ...found, state: 'tooLarge' as const };
      left -= found.bytes;
      return found;
    });
}

/** One lockfile as mon_lockfile sent it. */
export function parseLockfileRead(framed: Framed, lockfile: FoundLockfile): InventoryFile {
  const [state = '', data = ''] = framed.rows('lockdata')[0] ?? [];
  if (state !== 'ok' || !BASE64.test(data))
    return unreadLockfile(lockfile.format, lockfile.file, 'unreadable');
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > INVENTORY_FILE_MAX_BYTES)
    return unreadLockfile(lockfile.format, lockfile.file, 'tooLarge');
  return lockfileOf(lockfile.format, lockfile.file, bytes.toString('utf8'));
}

/** An app's name in a location: its folder's, or its parent's for a live release found as `…/current`. */
export function appName(appPath: string): string {
  const parts = appPath.split('/').filter(Boolean);
  const last = parts.at(-1) ?? appPath;
  return last === 'current' && parts.length > 1 ? (parts.at(-2) ?? last) : last;
}
