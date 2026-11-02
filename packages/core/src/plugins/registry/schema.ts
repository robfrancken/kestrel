import { ConformanceSummarySchema, ExternalIdSchema, PluginClaimsSchema } from '@suite/contracts';
import { DRIVER_PLATFORMS, EXTERNAL_DRIVER_FEATURES } from '@suite/driver-api/protocol';
import { z } from 'zod';

import { RegistryError } from './signature';

// The registry's list, `format: 1` (WP 5.2 §3.1): the exact text inside registry.json, parsed only after its signature
// verifies. Every field is bounded, and the cross-checks pin each artifact to its own driver's GitHub repository, so a
// listing can't point an install anywhere else. Freshness against the cache (sequence, expiry, app version) is the
// service's: an expired cached list still lists drivers.

/** The highest `sequence`, so no list can push the high-water mark out of reach (approval change 2). */
export const MAX_SEQUENCE = 2 ** 31;
/** How far ahead of this computer's clock a list may say it was made (approval change 2). */
export const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;
/** How long a list may say it lasts (Q4). */
export const MAX_LIFETIME_MS = 180 * 24 * 60 * 60 * 1000;
export const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;
const GITHUB = 'https://github.com';

const semver = z
  .string()
  .max(64)
  .regex(/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/);
const iso = z.iso.datetime({ offset: true });
const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const segment = /^[A-Za-z0-9._+-]{1,128}$/;
const repositoryPattern = /^https:\/\/github\.com\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/;
const unique = (items: readonly string[]): boolean => new Set(items).size === items.length;

const ArtifactSchema = z.object({
  platform: z.enum(DRIVER_PLATFORMS),
  url: z.string().max(512),
  sha256,
  size: z.number().int().min(1).max(MAX_ARTIFACT_BYTES),
});

const VersionSchema = z.object({
  version: semver,
  protocol: z
    .string()
    .max(16)
    .regex(/^\d+\.\d+$/),
  publishedAt: iso,
  minAppVersion: semver.nullable(),
  manifestSha256: sha256,
  claims: PluginClaimsSchema.refine(
    (claims) =>
      claims.features.every((feature) => (EXTERNAL_DRIVER_FEATURES as readonly string[]).includes(feature)),
    'A feature external drivers can’t have',
  ),
  artifacts: z
    .array(ArtifactSchema)
    .min(1)
    .max(DRIVER_PLATFORMS.length)
    .refine((artifacts) => unique(artifacts.map((a) => a.platform)), 'One artifact per platform'),
  conformance: ConformanceSummarySchema.nullable(),
});

const PluginSchema = z.object({
  id: ExternalIdSchema,
  kind: z.literal('driver'),
  name: z.string().min(1).max(64),
  description: z.string().max(500).nullable().optional(),
  publisher: z.object({
    github: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/),
    githubId: z.number().int().positive(),
    name: z.string().min(1).max(64),
  }),
  license: z
    .string()
    .max(64)
    .regex(/^[A-Za-z0-9.+:() -]+$/),
  repository: z
    .string()
    .regex(repositoryPattern)
    .refine((url) => !/\/\.{1,2}$/.test(url), "A repository's name is never . or .."),
  versions: z
    .array(VersionSchema)
    .min(1)
    .max(50)
    .refine((versions) => unique(versions.map((v) => v.version)), 'A version is listed twice'),
});

const RevokedSchema = z.object({
  id: ExternalIdSchema,
  versions: z.union([z.literal('*'), z.array(semver).max(50)]),
  reason: z.string().min(1).max(200),
  revokedAt: iso,
});

const IndexSchema = z.object({
  format: z.literal(1),
  sequence: z.number().int().min(1).max(MAX_SEQUENCE),
  generatedAt: iso,
  expiresAt: iso,
  minAppVersion: semver.nullable(),
  plugins: z
    .array(PluginSchema)
    .max(1000)
    .refine((plugins) => unique(plugins.map((p) => p.id)), 'A driver is listed twice'),
  revoked: z.array(RevokedSchema).max(1000),
});

export type RegistryIndex = z.infer<typeof IndexSchema>;
export type RegistryPlugin = RegistryIndex['plugins'][number];
export type RegistryVersion = RegistryPlugin['versions'][number];

/**
 * Why an artifact URL isn't its driver's own release asset, or null: exactly
 * `<origin>/<owner>/<repo>/releases/download/<tag>/<file>.suitedriver`, the plugin's own repository (any case).
 */
export function artifactProblem(url: string, repository: string, origin: string = GITHUB): string | null {
  const repo = repositoryPattern.exec(repository);
  if (!repo) return 'the repository isn’t a GitHub repository';
  if (!url.startsWith(`${origin}/`)) return 'the artifact isn’t on GitHub';
  const parts = url.slice(origin.length + 1).split('/');
  const [owner, name, releases, download, tag, file, ...rest] = parts;
  if (rest.length > 0 || releases !== 'releases' || download !== 'download')
    return 'the artifact isn’t a release asset';
  if (owner?.toLowerCase() !== repo[1]?.toLowerCase() || name?.toLowerCase() !== repo[2]?.toLowerCase())
    return 'the artifact is in another repository';
  for (const part of [tag, file])
    if (!part || !segment.test(part) || part === '.' || part === '..' || part.includes('..'))
      return 'the artifact’s tag or file name isn’t allowed';
  if (!file?.endsWith('.suitedriver')) return 'the artifact isn’t a .suitedriver file';
  return null;
}

/** Parses the index text and checks every rule of §3.1; throws RegistryError `invalid` naming the first broken one. */
export function parseIndex(indexText: string, opts: { now: Date; artifactOrigin?: string }): RegistryIndex {
  let value: unknown;
  try {
    value = JSON.parse(indexText);
  } catch {
    throw new RegistryError('invalid', "The registry list isn't valid JSON.");
  }
  const parsed = IndexSchema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new RegistryError(
      'invalid',
      `The registry list breaks a rule at ${issue?.path.join('.') ?? '?'}: ${issue?.message ?? ''}`,
    );
  }
  const index = parsed.data;
  const generated = Date.parse(index.generatedAt);
  const expires = Date.parse(index.expiresAt);
  if (generated > opts.now.getTime() + MAX_FUTURE_MS)
    throw new RegistryError('invalid', 'The registry list says it was made in the future.');
  if (expires <= generated || expires - generated > MAX_LIFETIME_MS)
    throw new RegistryError('invalid', 'The registry list expires too late, or before it was made.');
  for (const plugin of index.plugins)
    for (const version of plugin.versions)
      for (const artifact of version.artifacts) {
        const problem = artifactProblem(artifact.url, plugin.repository, opts.artifactOrigin);
        if (problem !== null)
          throw new RegistryError(
            'invalid',
            `${plugin.id} ${version.version} (${artifact.platform}): ${problem}.`,
          );
      }
  return index;
}
