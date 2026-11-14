import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import {
  BACKUP_SLUG_PATTERN,
  DeployPathSchema,
  MANAGED_PATH_PATTERNS,
  ManagedPathSchema,
  ProvisionDeployUserSchema,
  suiteError,
  type DeployUnsafeValueData,
  type ManagedFileArea,
  type SuiteErrorException,
} from '@suite/contracts';

import type { LinkedEnvironment, PlannedFile, PlannedOperation } from './area';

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

/** A file of root's, 0644, at a managed path, as every area but TLS's renewal hook writes it; null removes it. */
export const rootFile = (path: string, body: string | null): PlannedFile => ({
  kind: 'file',
  path,
  owner: 'root',
  group: 'root',
  mode: '0644',
  body,
});

/** A command a change set runs as root, and why. */
export const command = (
  why: Extract<PlannedOperation, { kind: 'command' }>['why'],
  ...argv: string[]
): PlannedOperation => ({ kind: 'command', argv, why });

/** The Project environment a change names; the engine always passes one for the site, workers and cron areas. */
export function environmentOf(environment: LinkedEnvironment | null): LinkedEnvironment {
  if (environment === null) throw new Error('This change names a Project environment');
  return environment;
}

/** `<exe>-<slug>`: the name of a Project environment's managed files, before each area's suffix. */
export const managedName = (path: string): string => `${PREFIX}${slug(path)}`;

/**
 * The area whose change set writes each of MANAGED_PATH_PATTERNS, in its order: provisioning's six, then a backup's
 * timer and script and a heartbeat's timer (deploy Phase 4 plan §3.4, §3.5), then the monitor login's sudoers file,
 * read helper and sources (monitor applet design §4.8; WP 16.14 builds the area that writes them), then the monitor
 * watcher's script, config and timer (§4.10, WP 16.20), then a backup's restore script (2.67.0, WP 15.28).
 */
const AREAS: readonly ManagedFileArea[] = [
  'site',
  'site',
  'workers',
  'cron',
  'tls',
  ...Array<ManagedFileArea>(6).fill('provision'),
  'backup',
  'backup',
  'heartbeat',
  ...Array<ManagedFileArea>(3).fill('monitorAccess'),
  ...Array<ManagedFileArea>(3).fill('monitorWatcher'),
  'backup',
];

const UNITS = '/etc/systemd/system/';
/**
 * The service units that systemd's one pattern holds besides provisioning's swap unit, each area's by its name: a
 * backup's `<exe>-backup-<slug>.service`, a heartbeat's `<exe>-heartbeat-<slug>[-fail].service`, and the monitor
 * watcher's `<exe>-monitor-watch.service`.
 */
const UNIT_AREAS: ReadonlyArray<[string, ManagedFileArea]> = [
  [`${UNITS}${PREFIX}backup-`, 'backup'],
  [`${UNITS}${PREFIX}heartbeat-`, 'heartbeat'],
  [`${UNITS}${PREFIX}monitor-watch.service`, 'monitorWatcher'],
];

/** The two sshd drop-ins provisioning writes, by their whole names (review of #318). */
export const SSHD_DROP_INS = [`00-${PREFIX}keys.conf`, `00-${PREFIX}hardening.conf`] as const;

/**
 * The managed folders whose files aren't named `<exe>-…` (deploy Phase 3 plan §3.2), each with the only names it
 * takes: sshd's two drop-ins, which sort before cloud-init's `50-cloud-init.conf`; the deploy user's keys file, named
 * for the user; and the profile in {brand}'s own folder.
 */
const FOLDER_NAMES: ReadonlyMap<string, (name: string) => boolean> = new Map([
  ['/etc/ssh/sshd_config.d/', (name: string) => (SSHD_DROP_INS as readonly string[]).includes(name)],
  // A backup's script and its restore's, named for its backup in {brand}'s own folder (deploy Phase 4 plan §3.4,
  // WP 15.28), the monitor login's read helper (monitor applet design §4.8) and the monitor watcher's script (§4.10).
  [
    `/usr/local/lib/${brand.executableName}/`,
    (name: string) =>
      name === 'monitor-read' ||
      name === 'monitor-watch.sh' ||
      BACKUP_SLUG_PATTERN.test(/^(?:backup|restore)-(.*)\.sh$/.exec(name)?.[1] ?? ''),
  ],
  // Named for a deploy user, never root or a system account: sshd reads the file as that user's keys (review of #320).
  [`/etc/ssh/${PREFIX}keys/`, (name: string) => ProvisionDeployUserSchema.safeParse(name).success],
  [
    `/etc/${brand.executableName}/`,
    (name: string) =>
      name === 'provision.conf' || name === 'monitor-sources.conf' || name === 'monitor-watch.conf',
  ],
]);

/** A path in one of the managed folders, named as that folder's managed files are: the only files a change set writes. */
export function isManagedPath(path: string): boolean {
  if (!ManagedPathSchema.safeParse(path).success) return false;
  const at = path.lastIndexOf('/') + 1;
  const name = path.slice(at);
  return (FOLDER_NAMES.get(path.slice(0, at)) ?? ((other: string) => other.startsWith(PREFIX)))(name);
}

export function managedArea(path: string): ManagedFileArea | null {
  if (!isManagedPath(path)) return null;
  const index = MANAGED_PATH_PATTERNS.findIndex((pattern) => pattern.test(path));
  const area = AREAS[index] ?? null;
  if (area !== 'provision') return area;
  return UNIT_AREAS.find(([prefix]) => path.startsWith(prefix))?.[1] ?? area;
}

/**
 * Root-owned, 0644; the renewal hook, a backup's script, the monitor login's read helper and the monitor watcher's
 * script are scripts that run, 0755; the monitor login's sudoers file is 0440, as visudo writes them.
 */
export const managedMode = (path: string): '0644' | '0755' | '0440' => {
  const area = managedArea(path);
  if (area === 'monitorAccess')
    return path.startsWith('/etc/sudoers.d/') ? '0440' : path.endsWith('/monitor-read') ? '0755' : '0644';
  return area === 'tls' || ((area === 'backup' || area === 'monitorWatcher') && path.endsWith('.sh'))
    ? '0755'
    : '0644';
};

/** INVALID_INPUT `unsafeValue`: `field` (a project file path such as `site.domains.0`) can't go into its file. */
export function unsafeValue(field: string): SuiteErrorException {
  return suiteError('INVALID_INPUT', `${field} can’t be written into the server’s configuration`, {
    hint: 'Use only the characters the setting allows.',
    data: { reason: 'unsafeValue', field } satisfies DeployUnsafeValueData,
  });
}

/** A path every server-side format reads as one word: no space, quote, `;`, brace, `%` or newline (§4.2). */
const PLAIN_PATH = /^(?:\/[A-Za-z0-9._-]+)+$/;

/** The environment's deploy path, checked: absolute and plain, as the contract says, and one word in any file. */
export function deployPath(path: string): string {
  if (!DeployPathSchema.safeParse(path).success || !PLAIN_PATH.test(path)) throw unsafeValue('path');
  return path;
}

/** `value` when it matches `pattern` whole; `unsafeValue` naming `field` otherwise. */
export function checked(field: string, value: string, pattern: RegExp): string {
  if (!pattern.test(value)) throw unsafeValue(field);
  return value;
}

/** A path from the Server (the app user's home), checked as one word in any file; null is refused too. */
export const plainPath = (field: string, value: string | null): string =>
  checked(field, value ?? '', PLAIN_PATH);

/** Users the app never runs as, besides root: nginx's own, which reaches every site's socket, and nobody. */
const SHARED_USERS: ReadonlySet<string> = new Set(['root', 'www-data', 'nobody']);

/** The app's user as a pool, a Supervisor program or a cron line runs it: a plain name, and never a shared user. */
export function checkedAppUser(user: string): string {
  checked('appUser', user, UNIX_NAME);
  if (SHARED_USERS.has(user))
    throw suiteError('INVALID_INPUT', `The app can’t run as ${user}: a shared user could reach every site`, {
      hint: 'Give the deploy path to the app’s own user (chown -R), then try again.',
      data: { reason: 'unsafeValue', field: 'appUser' } satisfies DeployUnsafeValueData,
    });
  return user;
}

/** Groups many users share: a log folder readable by one would be readable by all of them. */
const SHARED_GROUPS: ReadonlySet<string> = new Set([
  'root',
  'adm',
  'sudo',
  'staff',
  'users',
  'www-data',
  'nogroup',
]);

/** The app user's primary group, as a folder only that user and root read is given to: its own, never a shared one. */
export function checkedAppGroup(group: string | null): string {
  checked('appGroup', group ?? '', UNIX_NAME);
  if (group === null || SHARED_GROUPS.has(group))
    throw suiteError('INVALID_INPUT', `The app’s group ${group ?? ''} is shared with other users`, {
      hint: 'Give the app’s user a group of its own (usermod -g), then try again.',
      data: { reason: 'unsafeValue', field: 'appGroup' } satisfies DeployUnsafeValueData,
    });
  return group;
}

/** The area templates (changes/templates/), bundled as text through Vite's `?raw`, like the job's apply.sh. */
const TEMPLATES = import.meta.glob<string>('./templates/*', {
  eager: true,
  query: '?raw',
  import: 'default',
});

export type TemplateName =
  | 'nginx-site.conf'
  | 'fpm-pool.conf'
  | 'supervisor-program.conf'
  | 'cron.conf'
  | 'tls-renewal-hook.sh'
  | 'swap.service'
  | 'auto-upgrades.conf'
  | 'sshd-keys.conf'
  | 'sshd-hardening.conf'
  | 'nodesource.sources'
  | 'nodesource.asc'
  | 'backup.service'
  | 'backup.timer'
  | 'backup.sh'
  | 'restore.sh'
  | 'heartbeat.service'
  | 'heartbeat.timer';

/** A template's text, as fillTemplate takes it. */
export function template(name: TemplateName): string {
  const text = TEMPLATES[`./templates/${name}`];
  if (text === undefined) throw new Error(`templates/${name} is missing from the bundle`);
  return text;
}

/**
 * A template's text (changes/templates/) with each `{{key}}` replaced by its value, and each block between
 * `{{#if flag}}` and `{{/if}}`, on lines of their own, kept only when its flag is set. The caller has checked every
 * value against the file's format; a value is inserted once and never read as template text. A key without a value,
 * or a block left open, is the template's mistake.
 */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
  flags: Readonly<Record<string, boolean>> = {},
): string {
  const kept: string[] = [];
  const open: boolean[] = [];
  for (const line of template.split('\n')) {
    const block = /^\{\{#if (\w+)\}\}$/.exec(line);
    if (block) {
      const flag = flags[block[1] ?? ''];
      if (flag === undefined) throw new Error(`The template's {{#if ${block[1] ?? ''}}} has no flag`);
      open.push(flag);
    } else if (line === '{{/if}}') {
      if (open.pop() === undefined) throw new Error('The template has an {{/if}} without its {{#if}}');
    } else if (open.every(Boolean)) kept.push(line);
  }
  if (open.length > 0) throw new Error('The template has an {{#if}} without its {{/if}}');
  return kept.join('\n').replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) throw new Error(`The template's {{${key}}} has no value`);
    return value;
  });
}
