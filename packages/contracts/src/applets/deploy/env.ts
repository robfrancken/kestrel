import { z } from 'zod';

import { utf8Text } from '#contracts/text';

// Deploy Phase 2 plan §3.6: the environment's `.env` file, edited write-only, and the deploy key created on the
// Server. Values travel only renderer → core → the server's stdin: no result, event, record, log or error carries one,
// and each is named `secret`, so the core's redactor scrubs it wherever it is logged by mistake. Only the deploy key's
// public half leaves the Server.

/** A key name as phpdotenv reads it. */
export const DEPLOY_ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
export const DEPLOY_ENV_KEYS_MAX = 500;
export const DEPLOY_ENV_CHANGES_MAX = 100;
export const DEPLOY_ENV_SECRET_MAX_BYTES = 16 * 1024;

/** One key of the file: its name and whether its value is empty, never the value. */
export interface DeployEnvKey {
  name: string;
  empty: boolean;
}

/** deploy.env.keys: the file's path on the Server, and its keys in file order (`truncated` past the cap). */
export interface DeployEnvKeys {
  file: string;
  exists: boolean;
  keys: DeployEnvKey[];
  truncated: boolean;
}

/**
 * One change: a key set to `secret`, or removed when it is null. The core refuses a value with a new line or a NUL, or
 * with both `'` and `${` (INVALID_INPUT `unsupportedEnvValue`, naming the key only), so phpdotenv reads back the exact
 * string.
 */
export interface DeployEnvChange {
  name: string;
  secret: string | null;
}

/**
 * The keys whose values changed since the release that was live before a run (deploy.env.changedSince), by name only:
 * the core compares salted hashes on the Server. `baseline` is null without a snapshot to compare with (a release
 * from before WP 15.10, or a first deploy).
 */
export interface DeployEnvChangedSince {
  baseline: { releaseId: string; deployId: string | null } | null;
  added: string[];
  removed: string[];
  changed: string[];
}

/** The deploy key's public half (`<meta>/deploy_key.pub`) and its SHA256 fingerprint. */
export interface DeployRepoKey {
  publicKey: string;
  fingerprint: string;
  comment: string;
}

/** A host key the git host offered (ssh-keyscan on the Server), for the user to compare with the host's published ones. */
export interface DeployRepoHostKey {
  type: 'ed25519' | 'ecdsa' | 'rsa';
  fingerprint: string;
}

/** The repository's host as the Server sees it: `known` when its key is already in the SSH user's known_hosts. */
export interface DeployRepoHost {
  name: string;
  port: number;
  known: boolean;
  fingerprints: DeployRepoHostKey[];
}

/** deploy.repoKey.get: `host` is null for a repository on the Server itself (a path), which needs no key. */
export interface DeployRepoKeyState {
  key: DeployRepoKey | null;
  host: DeployRepoHost | null;
}

/** OpenSSH's SHA256 fingerprint: `SHA256:` and 43 characters of unpadded base64. */
export const DEPLOY_SSH_FINGERPRINT_PATTERN = /^SHA256:[A-Za-z0-9+/]{43}$/;

export const DeployEnvNameSchema = z.string().regex(DEPLOY_ENV_NAME_PATTERN, 'Must be a .env key name');
export const DeploySshFingerprintSchema = z.string().regex(DEPLOY_SSH_FINGERPRINT_PATTERN);

export const DeployEnvKeySchema = z.object({ name: DeployEnvNameSchema, empty: z.boolean() });

export const DeployEnvKeysSchema = z.object({
  file: z.string().max(1024),
  exists: z.boolean(),
  keys: z.array(DeployEnvKeySchema).max(DEPLOY_ENV_KEYS_MAX),
  truncated: z.boolean(),
});

export const DeployEnvChangeSchema = z.strictObject({
  name: DeployEnvNameSchema,
  secret: utf8Text(DEPLOY_ENV_SECRET_MAX_BYTES, 'A value').nullable(),
});

export const DeployEnvChangesSchema = z
  .array(DeployEnvChangeSchema)
  .min(1)
  .max(DEPLOY_ENV_CHANGES_MAX)
  .refine(
    (changes) => new Set(changes.map((change) => change.name)).size === changes.length,
    'Each key once',
  );

const names = z.array(DeployEnvNameSchema).max(DEPLOY_ENV_KEYS_MAX);

export const DeployEnvChangedSinceSchema = z.object({
  baseline: z.object({ releaseId: z.string(), deployId: z.string().nullable() }).nullable(),
  added: names,
  removed: names,
  changed: names,
});

export const DeployRepoKeySchema = z.object({
  publicKey: z
    .string()
    .max(1024)
    .regex(/^ssh-ed25519 [A-Za-z0-9+/]+={0,2}(?: [A-Za-z0-9._@:/ -]*)?$/, 'Not an ed25519 public key'),
  fingerprint: DeploySshFingerprintSchema,
  comment: z
    .string()
    .max(256)
    .regex(/^[A-Za-z0-9._@:/ -]*$/),
});

export const DeployRepoHostKeySchema = z.object({
  type: z.enum(['ed25519', 'ecdsa', 'rsa']),
  fingerprint: DeploySshFingerprintSchema,
});

export const DeployRepoHostSchema = z.object({
  name: z.string().min(1).max(253),
  port: z.number().int().min(1).max(65_535),
  known: z.boolean(),
  fingerprints: z.array(DeployRepoHostKeySchema).max(8),
});

export const DeployRepoKeyStateSchema = z.object({
  key: DeployRepoKeySchema.nullable(),
  host: DeployRepoHostSchema.nullable(),
});
