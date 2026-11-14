import { z } from 'zod';

import { hasControl } from '#contracts/text';
import { MonitorIdSchema, MonitorNameSchema, MonitorTimeSchema } from './servers';

// Monitor applet design §4.6 and MON-21 (WP 16.9, Phase 2): what a scan finds installed. OS packages (dpkg's source
// packages, rpm), the live release's backend and front-end lockfiles, and the same files in the local Project. Only a
// public package's ecosystem, name and version are ever sent to OSV (MON-20); a private one is listed, never sent.

/**
 * An OSV ecosystem, exactly as OSV names it: a fixed set, so nothing else (a host, a path) can pass as one.
 * `Ubuntu:Pro:<version>:LTS` holds a `+esm` version. `Red Hat:<CPE>` (2.63.0) is the product stream from os-release's
 * CPE_NAME after `cpe:/o:redhat:`, as OSV writes it: `Red Hat:enterprise_linux:9::baseos`.
 */
export const MONITOR_ECOSYSTEM_PATTERN =
  /^(?:Debian:\d{1,3}|Ubuntu:(?:Pro:)?\d{2}\.\d{2}(?::LTS)?|AlmaLinux:\d{1,3}|Rocky Linux:\d{1,3}|Red Hat:[a-z][a-z0-9_]{0,39}:\d{1,2}(?:\.\d{1,2})?(?:::[a-z][a-z0-9_]{0,39})?|Packagist|npm|PyPI|RubyGems|Go|crates\.io)$/;
export const MonitorEcosystemSchema = z.string().max(64).regex(MONITOR_ECOSYSTEM_PATTERN);

/** A package as OSV takes it; the name is the ecosystem's own (`laravel/framework`, `@acme/ui`, `openssl`). */
export interface MonitorPackage {
  ecosystem: string;
  name: string;
  version: string;
}

const packageText = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .refine((value) => !hasControl(value), 'No control characters');

export const MonitorPackageSchema = z.object({
  ecosystem: MonitorEcosystemSchema,
  name: packageText(214),
  version: packageText(128),
});

/** Where a scan looks: the OS, the live release's backend or front-end, or the local Project. */
export const MONITOR_SCOPES = ['os', 'backend', 'frontend', 'project'] as const;
export type MonitorScope = (typeof MONITOR_SCOPES)[number];
export const MonitorScopeSchema = z.enum(MONITOR_SCOPES);

/**
 * Where a package was found: the server's OS, a file of an app's live release, or a file of the local Project. `file`
 * is relative to the release or the Project (`vendor/composer/installed.json`); `dev` marks a dev dependency.
 */
export type MonitorLocation =
  | { kind: 'os' }
  | { kind: 'release'; app: string; file: string; dev: boolean }
  | { kind: 'project'; projectId: string; file: string; dev: boolean };

/**
 * A relative path inside a release or a Project, with `/` between its parts: never absolute (`/x`, `\x`, `C:x`),
 * no `..` part (split on either slash, for a Project on Windows), no control characters.
 */
export const MonitorRelativeFileSchema = z
  .string()
  .min(1)
  .max(1024)
  .refine(
    (file) => !/^(?:[\\/]|[A-Za-z]:)/.test(file) && !file.split(/[\\/]/).includes('..'),
    'A path inside the folder',
  )
  .refine((file) => !hasControl(file), 'No control characters');

export const MonitorLocationSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('os') }),
  z.object({
    kind: z.literal('release'),
    app: MonitorNameSchema,
    file: MonitorRelativeFileSchema,
    dev: z.boolean(),
  }),
  z.object({
    kind: z.literal('project'),
    projectId: MonitorIdSchema,
    file: MonitorRelativeFileSchema,
    dev: z.boolean(),
  }),
]);

/** The files a scan reads, by format (§4.6 step 1). `.env`, `.npmrc` and `auth.json` are never read. */
export const MONITOR_INVENTORY_FORMATS = [
  'dpkg',
  'rpm',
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
] as const;
export type MonitorInventoryFormat = (typeof MONITOR_INVENTORY_FORMATS)[number];

/** `tooLarge`: over 16 MiB, not read; `unparsable`: its schema refused it. */
export const MONITOR_INVENTORY_FILE_STATES = [
  'ok',
  'missing',
  'unreadable',
  'tooLarge',
  'unparsable',
] as const;
export type MonitorInventoryFileState = (typeof MONITOR_INVENTORY_FILE_STATES)[number];

/** One file a scan read (or the OS package database), with how many packages it listed. */
export interface MonitorInventoryFile {
  scope: MonitorScope;
  format: MonitorInventoryFormat;
  location: MonitorLocation;
  state: MonitorInventoryFileState;
  packages: number;
}

const count = z.number().int().nonnegative();

export const MonitorInventoryFileSchema = z.object({
  scope: MonitorScopeSchema,
  format: z.enum(MONITOR_INVENTORY_FORMATS),
  location: MonitorLocationSchema,
  state: z.enum(MONITOR_INVENTORY_FILE_STATES),
  packages: count,
});

/** `private`: listed as "not checked (private)" and never sent (§4.6 step 2); `unchecked`: vulnerability data is off. */
export const MONITOR_PACKAGE_CHECKS = ['checked', 'private', 'unchecked'] as const;
export type MonitorPackageCheck = (typeof MONITOR_PACKAGE_CHECKS)[number];

/** One installed package and what is known about it. */
export interface MonitorInventoryItem {
  package: MonitorPackage;
  scope: MonitorScope;
  location: MonitorLocation;
  check: MonitorPackageCheck;
  findings: number; // open findings, ignored ones left out
  checkedAt: string | null;
}

export const MonitorInventoryItemSchema = z.object({
  package: MonitorPackageSchema,
  scope: MonitorScopeSchema,
  location: MonitorLocationSchema,
  check: z.enum(MONITOR_PACKAGE_CHECKS),
  findings: count,
  checkedAt: MonitorTimeSchema.nullable(),
});

export const MONITOR_INVENTORY_PAGE_MAX = 500;
export const MONITOR_INVENTORY_QUERY_MAX = 214;
