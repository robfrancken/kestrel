import { z } from 'zod';

import { event, method, VoidResult } from './catalog';
import {
  DRIVER_FEATURES,
  DRIVER_UNAVAILABLE_REASONS,
  EXTERNAL_ID_PATTERN,
  ExternalIdSchema,
  type DriverInfo,
} from './drivers';
import { LocalAbsolutePathSchema } from './paths';

// WP 5.2 (2.48.0, 02 §5.ay; plan `.superpowers/plans/2026-10-29-wp-5.2-plugin-manager.md` §5): the plugin manager.
// The driver registry is one signed file, `registry.json` (docs/protocols/plugin-registry.md), which the core verifies
// against keys built into the app and caches; `plugins.index` fetches it only when asked to. An install always passes
// main's trust prompt (`main.confirmPlugin`), which only the core asks, so no window can install without the user
// seeing who published the driver and what it claims.

export const PLUGIN_LIMITS = {
  listings: 1000,
  versions: 50,
  engines: 8,
  urlSchemes: 32,
  fileExtensions: 64,
  groups: 64,
  text: 200,
} as const;

/** An install's steps: `copy` is a local file's, `download` a listing's; the rest are both's. */
export const PLUGIN_INSTALL_STEPS = ['trust', 'download', 'copy', 'extract', 'verify', 'place'] as const;
export type PluginInstallStep = (typeof PLUGIN_INSTALL_STEPS)[number];
export const PLUGIN_INSTALL_STATES = ['running', 'done', 'failed', 'cancelled'] as const;
export type PluginInstallState = (typeof PLUGIN_INSTALL_STATES)[number];
export const PLUGIN_INSTALL_PROBLEMS = [
  'network',
  'sizeMismatch',
  'checksumMismatch',
  'unsafeArchive',
  'diskFull',
  'manifestMismatch',
  'binaryMismatch',
  'notForThisPlatform',
  'incompatible',
  'engineTaken',
  'revoked',
  'busy',
] as const;
export type PluginInstallProblem = (typeof PLUGIN_INSTALL_PROBLEMS)[number];

/**
 * Why the registry's list couldn't be used. `unknownKey`, `keyRetired` and `keyRevoked`: the key that signed a newly
 * fetched list; a retired key (a routine rotation) still verifies the cached list, and installs recorded under it stay
 * trusted. `rolledBack`: a `sequence` below (or equal to, with other bytes) one already seen. `notSetUp`: the app has
 * no registry keys yet.
 */
export const REGISTRY_PROBLEMS = [
  'network',
  'tooLarge',
  'invalid',
  'signatureInvalid',
  'unknownKey',
  'keyRetired',
  'keyRevoked',
  'expired',
  'rolledBack',
  'appTooOld',
  'notSetUp',
] as const;
export type RegistryProblem = (typeof REGISTRY_PROBLEMS)[number];

/**
 * `data.reason` of an INVALID_INPUT from `plugins.*`. `notChosen`: installFile of a path the user didn't pick (grant
 * `plugin`); `notNewer`: an install of a version at or below the trusted, ready one (going back is only through Roll
 * back); `noPrevious`: a rollback with no previous version.
 */
export const PLUGIN_REASONS = ['notChosen', 'notNewer', 'noPrevious'] as const;
export type PluginReason = (typeof PLUGIN_REASONS)[number];

/** A registry driver's publisher: its GitHub account, which the first submission fixes. `url` is its profile. */
export interface PluginPublisher {
  name: string;
  github: string;
  url: string;
}

/** What a driver version serves: these appear in the trust prompt, and a change makes it show again. */
export interface PluginClaims {
  engines: { engine: string; displayName: string }[];
  urlSchemes: string[];
  fileExtensions: string[];
  features: NonNullable<DriverInfo['capabilities']['features']>;
}

export interface ConformanceEngineResult {
  passed: string[];
  skipped: { group: string; reason: string }[];
  failed: { group: string; test: string }[];
}

/** The conformance run the registry recorded for a version (`pnpm driver:conformance --summary`), by engine. */
export interface ConformanceSummary {
  suite: string;
  ranAt: string;
  platform: string;
  engines: Record<string, ConformanceEngineResult>;
}

export interface PluginVersionListing {
  version: string;
  protocol: string;
  publishedAt: string;
  platforms: string[];
  claims: PluginClaims;
  conformance: ConformanceSummary | null;
  /** This platform's archive, or null when the version has none for it. */
  archive: { size: number; sha256: string } | null;
  installable:
    | { ok: true }
    | {
        ok: false;
        reason: 'platform' | 'protocol' | 'appTooOld' | 'revoked' | 'engineTaken' | 'expired';
        message: string;
      };
}

export interface PluginListing {
  id: string;
  kind: 'driver';
  name: string;
  description: string | null;
  publisher: PluginPublisher;
  license: string;
  repository: string;
  /** Newest first. */
  versions: PluginVersionListing[];
}

export interface PluginIndex {
  state: 'fresh' | 'cached' | 'none';
  /** The list's host. */
  source: string;
  fetchedAt: string | null;
  expiresAt: string | null;
  problem: { reason: RegistryProblem; message: string } | null;
  plugins: PluginListing[];
}

export interface InstalledPlugin {
  id: string;
  name: string;
  version: string;
  previousVersion: string | null;
  source: 'registry' | 'file';
  publisher: PluginPublisher | null;
  claims: PluginClaims;
  archiveSha256: string;
  installedAt: string;
  status: 'ready' | 'unavailable';
  unavailable: NonNullable<DriverInfo['unavailable']> | null;
  /** A newer version from the cached, unexpired list. */
  update: string | null;
  conformance: ConformanceSummary | null;
}

export interface PluginProgress {
  installId: string;
  /** Null until a file's manifest is read. */
  id: string | null;
  version: string | null;
  step: PluginInstallStep;
  state: PluginInstallState;
  received: number;
  total: number;
  problem: PluginInstallProblem | null;
  /** Written by the core, never a path. */
  detail: string | null;
}

const text = z.string().max(PLUGIN_LIMITS.text);
const shortText = z.string().min(1).max(64);
const iso = z.string().max(40);
const semver = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const githubLogin = z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/);
/** Exactly `https://github.com/<owner>/<repo>`: a driver's repository is public on GitHub. */
const githubRepository = z
  .string()
  .regex(/^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/)
  .refine((url) => !/\/\.{1,2}$/.test(url), "A repository's name is never . or ..");
const uniqueSorted = (items: readonly string[]): boolean =>
  items.every((item, i) => i === 0 || (items[i - 1] ?? '') < item);

export const PluginPublisherSchema = z
  .object({ name: shortText, github: githubLogin, url: z.string().max(60) })
  .refine((p) => p.url === `https://github.com/${p.github}`, {
    message: "The publisher's url is its GitHub profile",
    path: ['url'],
  });

export const PluginClaimsSchema = z.object({
  engines: z
    .array(z.object({ engine: ExternalIdSchema, displayName: shortText }))
    .min(1)
    .max(PLUGIN_LIMITS.engines),
  urlSchemes: z
    .array(z.string().regex(/^[a-z][a-z0-9+.-]{0,31}$/))
    .max(PLUGIN_LIMITS.urlSchemes)
    .refine(uniqueSorted, 'URL schemes are sorted and unique'),
  fileExtensions: z
    .array(z.string().regex(/^[a-z0-9]{1,16}$/))
    .max(PLUGIN_LIMITS.fileExtensions)
    .refine(uniqueSorted, 'File extensions are sorted and unique'),
  features: z.array(z.enum(DRIVER_FEATURES)).max(DRIVER_FEATURES.length),
});

const group = z.string().min(1).max(PLUGIN_LIMITS.text);
export const ConformanceEngineResultSchema = z.object({
  passed: z.array(group).max(PLUGIN_LIMITS.groups),
  skipped: z.array(z.object({ group, reason: text })).max(PLUGIN_LIMITS.groups),
  failed: z.array(z.object({ group, test: text })).max(PLUGIN_LIMITS.groups * 4),
});

export const ConformanceSummarySchema = z.object({
  suite: z.string().max(64),
  ranAt: iso,
  platform: z.string().max(32),
  engines: z
    .record(z.string().regex(EXTERNAL_ID_PATTERN), ConformanceEngineResultSchema)
    .refine((engines) => Object.keys(engines).length <= PLUGIN_LIMITS.engines, 'At most 8 engines'),
});

export const PluginVersionListingSchema = z.object({
  version: semver,
  protocol: z
    .string()
    .max(16)
    .regex(/^\d+\.\d+$/),
  publishedAt: iso,
  platforms: z.array(z.string().max(32)).max(6),
  claims: PluginClaimsSchema,
  conformance: ConformanceSummarySchema.nullable(),
  archive: z.object({ size: z.number().int().positive(), sha256 }).nullable(),
  installable: z.discriminatedUnion('ok', [
    z.object({ ok: z.literal(true) }),
    z.object({
      ok: z.literal(false),
      reason: z.enum(['platform', 'protocol', 'appTooOld', 'revoked', 'engineTaken', 'expired']),
      message: text,
    }),
  ]),
});

export const PluginListingSchema = z.object({
  id: ExternalIdSchema,
  kind: z.literal('driver'),
  name: shortText,
  description: z.string().max(500).nullable(),
  publisher: PluginPublisherSchema,
  license: z.string().max(64),
  repository: githubRepository,
  versions: z.array(PluginVersionListingSchema).min(1).max(PLUGIN_LIMITS.versions),
});

export const PluginIndexSchema = z.object({
  state: z.enum(['fresh', 'cached', 'none']),
  source: z.string().max(253),
  fetchedAt: iso.nullable(),
  expiresAt: iso.nullable(),
  problem: z.object({ reason: z.enum(REGISTRY_PROBLEMS), message: text }).nullable(),
  plugins: z.array(PluginListingSchema).max(PLUGIN_LIMITS.listings),
});

export const InstalledPluginSchema = z.object({
  id: ExternalIdSchema,
  name: shortText,
  version: semver,
  previousVersion: semver.nullable(),
  source: z.enum(['registry', 'file']),
  publisher: PluginPublisherSchema.nullable(),
  claims: PluginClaimsSchema,
  archiveSha256: sha256,
  installedAt: iso,
  status: z.enum(['ready', 'unavailable']),
  unavailable: z.object({ reason: z.enum(DRIVER_UNAVAILABLE_REASONS), message: text }).nullable(),
  update: semver.nullable(),
  conformance: ConformanceSummarySchema.nullable(),
});

export const PluginProgressSchema = z.object({
  installId: z.string().min(1).max(64),
  id: ExternalIdSchema.nullable(),
  version: semver.nullable(),
  step: z.enum(PLUGIN_INSTALL_STEPS),
  state: z.enum(PLUGIN_INSTALL_STATES),
  received: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  problem: z.enum(PLUGIN_INSTALL_PROBLEMS).nullable(),
  detail: text.nullable(),
});

const installId = z.strictObject({ installId: z.string().min(1).max(64) });
const byId = z.strictObject({ id: ExternalIdSchema });
const windowId = z.string().nullable();

export const PLUGINS_METHODS = {
  // Fetches the signed list only with `stale` (the cache is missing or older than 10 minutes) or `always`; `never`
  // reads the cache. A refused list never replaces the cache: the answer is the cached list with the refusal.
  'plugins.index': method(
    z.strictObject({ refresh: z.enum(['never', 'stale', 'always']) }),
    PluginIndexSchema,
    '5.2',
  ),
  'plugins.installed': method(z.strictObject({}), z.array(InstalledPluginSchema), '5.2'),
  // After main's trust prompt: PROMPT_CANCELLED on a decline. Before the prompt: INVALID_INPUT `notNewer` for a version
  // at or below the trusted, ready one; NOT_FOUND for a version the list doesn't have; UNSUPPORTED for a listing that
  // isn't installable (its `installable.message`).
  'plugins.install': method(
    z.strictObject({ id: ExternalIdSchema, version: semver, windowId }),
    installId,
    '5.2',
  ),
  // A `.suitedriver` file the user picked (grant `plugin`); INVALID_INPUT `notChosen` without it.
  'plugins.installFile': method(
    z.strictObject({ path: LocalAbsolutePathSchema, windowId }),
    installId,
    '5.2',
  ),
  'plugins.cancelInstall': method(installId, VoidResult, '5.2'),
  // INVALID_INPUT `noPrevious` when there is no previous version.
  'plugins.rollback': method(byId, VoidResult, '5.2'),
  'plugins.uninstall': method(byId, VoidResult, '5.2'),
} as const;

export const PLUGINS_EVENTS = {
  'plugins.changed': event(
    z.object({ ids: z.array(ExternalIdSchema).max(PLUGIN_LIMITS.listings) }),
    'broadcast',
  ),
  // At most 4 a second per install, and at each new step.
  'plugins.progress': event(PluginProgressSchema, 'broadcast'),
} as const;

/** What main's trust prompt shows: who published the driver, what it claims, and what changed since the last one. */
export const ConfirmPluginParamsSchema = z.object({
  windowId: z.string().nullable(), // parents the dialog; a wrong id only misplaces it
  plugin: z.object({
    id: ExternalIdSchema,
    name: shortText,
    version: semver,
    update: z.boolean(),
    source: z.enum(['registry', 'file']),
    publisher: PluginPublisherSchema.nullable(),
    repository: githubRepository.nullable(),
    license: z.string().max(64).nullable(),
    claims: PluginClaimsSchema,
    conformance: ConformanceSummarySchema.nullable(),
    archiveSha256: sha256,
    previous: z
      .object({
        publisher: PluginPublisherSchema.nullable(),
        source: z.enum(['registry', 'file']),
        claims: PluginClaimsSchema,
      })
      .nullable(),
  }),
});
