import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import {
  MANAGED_PATH_PATTERNS,
  ManagedPathSchema,
  suiteError,
  type DeployUnsafeValueData,
  type ManagedFileArea,
  type SuiteErrorException,
} from '@suite/contracts';

// What every area's renderer shares (deploy Phase 2 plan §3.4, §4.2): the names of the files {applet.deploy}
// manages, and the refusal for a value a file format can't hold. Each renderer checks every value it inserts against
// that format and refuses rather than escapes, naming the field, never the value: the contract's schemas checked them
// already, but a project file edited by hand reaches the renderer too.

/** Every managed name starts `<exe>-`, fixed at the first public release (D13). */
const PREFIX = `${brand.executableName}-`;
const SLUG_MAX = 60;

/** A user or group name the renderers insert into a file or an `install -o`. */
export const UNIX_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

/**
 * A deploy path's segments joined with `-`, with `.` as `_` (`/var/www/shop` → `var-www-shop`). Above 60 characters,
 * its first 51, `-`, and the first 8 hex characters of SHA-256(path), so two long paths never share a name.
 */
export function slug(path: string): string {
  const joined = path.split('/').filter(Boolean).join('-').replaceAll('.', '_');
  if (joined.length <= SLUG_MAX) return joined;
  return `${joined.slice(0, 51)}-${createHash('sha256').update(path, 'utf8').digest('hex').slice(0, 8)}`;
}

/** `<exe>-<slug>`: the name of a Project environment's managed files, before each area's suffix. */
export const managedName = (path: string): string => `${PREFIX}${slug(path)}`;

/** The area whose change set writes each of MANAGED_PATH_PATTERNS, in its order. */
const AREAS: readonly ManagedFileArea[] = ['site', 'site', 'workers', 'cron', 'tls'];

/** A path in one of the managed folders whose name starts `<exe>-`: the only files a change set writes. */
export const isManagedPath = (path: string): boolean =>
  ManagedPathSchema.safeParse(path).success && path.slice(path.lastIndexOf('/') + 1).startsWith(PREFIX);

export function managedArea(path: string): ManagedFileArea | null {
  if (!isManagedPath(path)) return null;
  const index = MANAGED_PATH_PATTERNS.findIndex((pattern) => pattern.test(path));
  return AREAS[index] ?? null;
}

/** Root-owned, 0644; the renewal hook is a script certbot runs, 0755. */
export const managedMode = (path: string): '0644' | '0755' => (managedArea(path) === 'tls' ? '0755' : '0644');

/** INVALID_INPUT `unsafeValue`: `field` (a project file path such as `site.domains.0`) can't go into its file. */
export function unsafeValue(field: string): SuiteErrorException {
  return suiteError('INVALID_INPUT', `${field} can’t be written into the server’s configuration`, {
    hint: 'Use only the characters the setting allows.',
    data: { reason: 'unsafeValue', field } satisfies DeployUnsafeValueData,
  });
}

/** `value` when it matches `pattern` whole; `unsafeValue` naming `field` otherwise. */
export function checked(field: string, value: string, pattern: RegExp): string {
  if (!pattern.test(value)) throw unsafeValue(field);
  return value;
}
