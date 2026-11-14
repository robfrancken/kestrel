import { z } from 'zod';

// Local sites Phase 3 plan §3.1 (WP 13.15, 2.32.0): runtimes {brand} downloads on request from a pinned manifest that
// ships inside the app. The renderer names a kind and a version, never a URL, a host or a checksum: the core takes
// those from the manifest, checks size and SHA-256 before extracting anything, and runs nothing before its probe.

export const MANAGED_RUNTIME_KINDS = [
  'php',
  'node',
  'mysql',
  'mariadb',
  'postgres',
  'redis',
  'mailpit',
  'cloudflared',
  's3', // B8 (2.76.0): RustFS, the S3 service's server
] as const;
export type ManagedRuntimeKind = (typeof MANAGED_RUNTIME_KINDS)[number];

export const MANAGED_RUNTIME_STATES = ['available', 'installing', 'installed'] as const;
export const RUNTIME_INSTALL_STEPS = ['download', 'verify', 'extract', 'probe'] as const;
export const RUNTIME_INSTALL_STATES = ['running', 'done', 'failed', 'cancelled'] as const;

export const RUNTIME_INSTALL_PROBLEMS = [
  'network',
  'sizeMismatch',
  'checksumMismatch',
  'signatureInvalid',
  'unsafeArchive',
  'diskFull',
  'probeFailed',
  'cpuUnsupported', // the probe died of SIGILL: the build needs a newer CPU
  'missingLibrary', // a Linux loader error; the event's detail names the library
  'extractorMissing', // no system tar or xz for a .tar.xz download
] as const;
export type RuntimeInstallProblem = (typeof RUNTIME_INSTALL_PROBLEMS)[number];

/** One manifest entry for this OS and CPU, joined with what is installed. */
export interface ManagedRuntime {
  kind: ManagedRuntimeKind;
  version: string; // '8.4.23', '24.11.0'
  line: string; // what a site's constraint matches: '8.4', '24'
  size: number; // the download's exact size in bytes
  diskBytes: number | null; // installed size, when installed
  state: (typeof MANAGED_RUNTIME_STATES)[number];
  update: string | null; // a newer version of this line in the manifest, when this one is installed
  inUse: boolean; // a running site process or native service uses it, so it can't be removed
  host: string; // where the download comes from, shown before installing
  licence: string; // SPDX id
}

export interface ManagedProgress {
  installId: string;
  kind: ManagedRuntimeKind;
  version: string;
  step: (typeof RUNTIME_INSTALL_STEPS)[number];
  state: (typeof RUNTIME_INSTALL_STATES)[number];
  received: number;
  total: number;
  problem: RuntimeInstallProblem | null;
  detail: string | null; // written by the core, never raw tool output
}

export const MAX_MANAGED_RUNTIMES = 256;

export const ManagedRuntimeKindSchema = z.enum(MANAGED_RUNTIME_KINDS);
/** A dotted version or line: '8.4', '8.4.23', '24', '1.32.0'. */
export const ManagedVersionSchema = z.string().regex(/^\d{1,4}(?:\.\d{1,4}){0,3}$/);
export const InstallIdSchema = z.string().min(1).max(64);
/** A download host as the manifest names it: lowercase DNS labels, at least two. */
export const DownloadHostSchema = z
  .string()
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/);
export const RuntimeInstallProblemSchema = z.enum(RUNTIME_INSTALL_PROBLEMS);

const bytes = z.number().int().nonnegative();

export const ManagedRuntimeSchema = z.object({
  kind: ManagedRuntimeKindSchema,
  version: ManagedVersionSchema,
  line: ManagedVersionSchema,
  size: bytes,
  diskBytes: bytes.nullable(),
  state: z.enum(MANAGED_RUNTIME_STATES),
  update: ManagedVersionSchema.nullable(),
  inUse: z.boolean(),
  host: DownloadHostSchema,
  licence: z.string().min(1).max(64),
});

export const ManagedProgressSchema = z.object({
  installId: InstallIdSchema,
  kind: ManagedRuntimeKindSchema,
  version: ManagedVersionSchema,
  step: z.enum(RUNTIME_INSTALL_STEPS),
  state: z.enum(RUNTIME_INSTALL_STATES),
  received: bytes,
  total: bytes,
  problem: RuntimeInstallProblemSchema.nullable(),
  detail: z.string().max(256).nullable(),
});
