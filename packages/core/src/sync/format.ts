import {
  secretKeyPaths,
  SYNC_ENTITY_KINDS,
  SYNC_ID_PATTERN,
  SYNC_SETTING_KEYS,
  type SyncEntityKind,
} from '@suite/contracts';
import { z } from 'zod';

import { canonicalJson } from '../util/canonical';

// The sync folder's format (WP 5.20 plan §3.2): its layout, the manifest, the entity envelope and their bytes.
// Everything here judges text someone else may have written: a name is matched against the layout before any path is
// built from it, the manifest can't ask for more work than format 1 allows, and an envelope is a strict object.

export const SYNC_FORMAT_VERSION = 1;
export const MANIFEST_FILE = 'manifest.json';

/** Each kind's folder under the root. */
export const SYNC_LAYOUT: Readonly<Record<SyncEntityKind, string>> = {
  connection: 'connections',
  group: 'groups',
  savedQuery: 'savedQueries',
  savedQueryFolder: 'savedQueryFolders',
  snippet: 'snippets',
  setting: 'settings',
};

/** Plan §3.2.4 and briefs/sync-plan.md change 9: what one run reads at most. */
export const SYNC_LIMITS = {
  manifestBytes: 16 * 1024,
  savedQueryBytes: 1024 * 1024,
  entityBytes: 256 * 1024,
  /** Files of one kind that match the layout. */
  filesPerKind: 10_000,
  /** Entries listed in one kind's folder, ignored names included. */
  entriesPerFolder: 12_000,
  /** Entries listed in the root, ignored names included. */
  entriesInRoot: 1_000,
  runBytes: 64 * 1024 * 1024,
  /** Brackets deep: JSON nested past this is refused before it is parsed. */
  depth: 64,
} as const;

/** The scrypt parameters of format 1, exactly: no file can ask for more memory or time (plan §3.2.2). */
export const SYNC_KDF = { kdf: 'scrypt', N: 131_072, r: 8, p: 1 } as const;

/** base64url of `bytes` bytes, unpadded. */
const base64url = (bytes: number) =>
  z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${Math.ceil((bytes * 4) / 3)}}$`));

export const EncryptionSchema = z.strictObject({
  kdf: z.literal(SYNC_KDF.kdf),
  N: z.literal(SYNC_KDF.N),
  r: z.literal(SYNC_KDF.r),
  p: z.literal(SYNC_KDF.p),
  salt: base64url(16),
  verifier: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(256),
});
export type SyncEncryption = z.infer<typeof EncryptionSchema>;

export const ManifestSchema = z.strictObject({
  format: z.literal('suite-sync'),
  version: z.literal(SYNC_FORMAT_VERSION),
  createdAt: z.iso.datetime({ offset: true }),
  encryption: EncryptionSchema.nullable(),
});
export type SyncManifest = z.infer<typeof ManifestSchema>;

/** A stored secret's key: `dbPassword`, `sshPassword:0`, `cloudSecret`. */
const SECRET_KEY = /^[A-Za-z]{1,32}(?::\d{1,2})?$/;
const SECRETS_MAX = 32;

export const EnvelopeSchema = z
  .strictObject({
    version: z.literal(SYNC_FORMAT_VERSION),
    kind: z.enum(SYNC_ENTITY_KINDS),
    id: z.string().max(128),
    modifiedAt: z.iso.datetime({ offset: true }),
    by: z.strictObject({ machine: z.string().max(64), label: z.string().max(64) }),
    data: z.unknown(),
    /** Secret key → sealed value (crypto.ts); connections only. */
    secrets: z
      .record(z.string().regex(SECRET_KEY), z.string().max(8192))
      .refine((secrets) => Object.keys(secrets).length <= SECRETS_MAX, 'Too many secrets')
      .optional(),
  })
  .refine(
    (envelope) => envelope.secrets === undefined || envelope.kind === 'connection',
    'Secrets on a connection only',
  );
export type SyncEnvelope = z.infer<typeof EnvelopeSchema>;

const SETTING_FILES = new Set<string>(SYNC_SETTING_KEYS);
const KIND_OF_DIR = new Map(Object.entries(SYNC_LAYOUT).map(([kind, dir]) => [dir, kind as SyncEntityKind]));

const validId = (kind: SyncEntityKind, id: string): boolean =>
  kind === 'setting' ? SETTING_FILES.has(id) : SYNC_ID_PATTERN.test(id);

/** An entity's file, relative to the root with `/`: null for an id the layout refuses. */
export function entityPath(kind: SyncEntityKind, id: string): string | null {
  return validId(kind, id) ? `${SYNC_LAYOUT[kind]}/${id}.json` : null;
}

/** The kind and id a file name in a kind's folder stands for, or null: such a name is never read. */
export function parseEntityName(dir: string, name: string): { kind: SyncEntityKind; id: string } | null {
  const kind = KIND_OF_DIR.get(dir);
  if (kind === undefined || !name.endsWith('.json')) return null;
  const id = name.slice(0, -'.json'.length);
  return validId(kind, id) ? { kind, id } : null;
}

/** The entity name an iCloud placeholder `.<name>.icloud` stands for, or null when `name` isn't one. */
export function placeholderOf(name: string): string | null {
  const match = /^\.(.+)\.icloud$/.exec(name);
  return match?.[1] ?? null;
}

/** Keys only this computer holds, or that only its own store may (plan §3.2.3). */
const PER_MACHINE = ['preConnect', 'storedSecrets', 'secretPolicy', 'createdAt', 'updatedAt', 'lastUsedAt'];

/**
 * The keys that make an entity file invalid: a per-machine key at the top of `data`, or a secret-looking key at any
 * depth. A setting's value is checked by its own schema instead, since some settings are keyed by user text.
 */
export function forbiddenKeys(kind: SyncEntityKind, data: unknown): string[] {
  if (kind === 'setting') return [];
  const found = new Set<string>();
  if (data !== null && typeof data === 'object' && !Array.isArray(data))
    for (const key of PER_MACHINE) if (Object.hasOwn(data, key)) found.add(key);
  for (const keyPath of secretKeyPaths(data)) found.add(String(keyPath.at(-1)));
  return [...found];
}

/** Whether JSON text nests brackets deeper than `max`, counted outside strings, without parsing it. */
export function nestsDeeperThan(text: string, max: number): boolean {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '[' || c === '{') {
      if (++depth > max) return true;
    } else if ((c === ']' || c === '}') && depth > 0) depth--;
  }
  return false;
}

/** Parses JSON text no deeper than SYNC_LIMITS.depth, or undefined. */
function parseJson(text: string): unknown {
  if (nestsDeeperThan(text, SYNC_LIMITS.depth)) return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The manifest, or why it can't be read. A `version` above format 1 is `formatTooNew`; one below the version this
 * computer pinned (`pin`), or anything else that isn't a format 1 manifest, is `manifestInvalid` (plan §3.2.2,
 * briefs/sync-plan.md change 8).
 */
export function parseManifest(
  text: string,
  pin: number | null,
): SyncManifest | { reason: 'formatTooNew' | 'manifestInvalid' } {
  const value = parseJson(text);
  const version = (value as { version?: unknown } | null | undefined)?.version;
  if (typeof version !== 'number' || !Number.isInteger(version)) return { reason: 'manifestInvalid' };
  if (version > SYNC_FORMAT_VERSION) return { reason: 'formatTooNew' };
  if (pin !== null && version < pin) return { reason: 'manifestInvalid' };
  const parsed = ManifestSchema.safeParse(value);
  return parsed.success ? parsed.data : { reason: 'manifestInvalid' };
}

/** An entity file's envelope, or null: unparsable, not a strict envelope, in another kind's place or id, or with forbidden keys. */
export function parseEntityFile(text: string, kind: SyncEntityKind, id: string): SyncEnvelope | null {
  const parsed = EnvelopeSchema.safeParse(parseJson(text));
  if (!parsed.success) return null;
  const envelope = parsed.data;
  if (envelope.kind !== kind || envelope.id !== id) return null;
  return forbiddenKeys(kind, envelope.data).length === 0 ? envelope : null;
}

/** The bytes of a file the core writes: canonical JSON and a newline, so equal data gives equal files. */
export const encodeFile = (value: unknown): Buffer => Buffer.from(`${canonicalJson(value)}\n`, 'utf8');
