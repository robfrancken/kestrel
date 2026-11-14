import { z } from 'zod';

import {
  NativeServiceIdSchema,
  NativeServiceKindSchema,
  NativeServiceStateSchema,
  ServiceEnvLineSchema,
  type NativeServiceKind,
  type NativeServiceState,
  type ServiceEnvLine,
} from './services';
import { MAX_SITES, SiteProblemSchema, type SiteProblem } from './sites';

// Local sites design §8 and the Phase 3 plan §3.3 (WP 13.17, 2.32.0): native services, one instance per kind and
// line for the whole user (every site shares it), from managed runtimes. Every listener is loopback, no instance has a
// password, and their data lives under <dataDir>. Where no upstream build exists for this OS, an instance is
// `available: false` and a site uses Compose services instead. B8 (2.76.0): `s3`, S3-compatible storage from RustFS,
// signs with a key pair the core makes per computer (2.78.0) and holds buckets, the first kind of entity.

export interface NativeService {
  id: string;
  kind: NativeServiceKind;
  line: string;
  version: string | null; // the installed runtime's version
  available: boolean;
  state: NativeServiceState;
  port: number | null;
  uiPort: number | null; // Mailpit's web UI, RustFS's console (B8)
  dataBytes: number | null;
  problem: SiteProblem | null;
  usedBy: string[]; // the sites whose .env points at it
  // The .env lines to use, shown with Copy, never written; never a secret (S3's secret key is a hidden line, B8).
  env: ServiceEnvLine[];
  unread: number | null; // Mailpit's unread messages
}

const port = z.number().int().min(1).max(65_535);

export const NativeServiceSchema = z.object({
  id: NativeServiceIdSchema,
  kind: NativeServiceKindSchema,
  line: z.string().regex(/^\d{1,2}(?:\.\d{1,2})?$/),
  version: z.string().max(64).nullable(),
  available: z.boolean(),
  state: NativeServiceStateSchema,
  port: port.nullable(),
  uiPort: port.nullable(),
  dataBytes: z.number().int().nonnegative().nullable(),
  problem: SiteProblemSchema.nullable(),
  usedBy: z.array(z.string().max(64)).max(MAX_SITES),
  env: z.array(ServiceEnvLineSchema).max(32),
  unread: z.number().int().nonnegative().nullable(),
});

/**
 * B8 (2.76.0): what a running native service holds that a site uses by name: an S3 service's buckets, the only kind
 * yet. The core reaches the instance over loopback, so a stopped one has none to list (`serviceNotRunning`). Creating
 * one is `execute`. Emptying one, or removing it with everything in it, is `destructive` with its name typed.
 */
export const NATIVE_ENTITY_KINDS = ['bucket'] as const;
export type NativeEntityKind = (typeof NATIVE_ENTITY_KINDS)[number];

export interface NativeEntity {
  kind: NativeEntityKind;
  name: string;
  createdAt: string | null; // ISO, as the service reports it
}

export const MAX_NATIVE_ENTITIES = 1000;
/** A bucket name as S3 allows one: 3 to 63 lowercase letters, digits, dots and hyphens, a letter or digit at each end. */
export const BUCKET_NAME_PATTERN = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const IP_ADDRESS = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const RESERVED_PREFIXES = ['xn--', 'sthree-'];
const RESERVED_SUFFIXES = ['-s3alias', '--ol-s3', '--x-s3', '.mrap'];

export const NativeEntityKindSchema = z.enum(NATIVE_ENTITY_KINDS);
export const BucketNameSchema = z.string().regex(BUCKET_NAME_PATTERN);
/** A name to create a bucket with: S3's naming rules besides the pattern, so the service never has to refuse it. */
export const NewBucketNameSchema = BucketNameSchema.refine(
  (name) =>
    !name.includes('..') &&
    !IP_ADDRESS.test(name) &&
    !RESERVED_PREFIXES.some((prefix) => name.startsWith(prefix)) &&
    !RESERVED_SUFFIXES.some((suffix) => name.endsWith(suffix)),
  'A bucket name has no "..", isn’t an IP address, and has no reserved prefix or suffix',
);

export const NativeEntitySchema = z.object({
  kind: NativeEntityKindSchema,
  name: BucketNameSchema,
  createdAt: z.string().max(64).nullable(),
});
