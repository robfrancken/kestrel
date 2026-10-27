import {
  DownloadHostSchema,
  ManagedRuntimeKindSchema,
  ManagedVersionSchema,
  type ManagedRuntimeKind,
} from '@suite/contracts';
import { z } from 'zod';

import { isLoopback } from '@suite/egress';
import MANIFEST_JSON from './manifest.json';

// The pinned manifest (sites Phase 3 plan §3.1.1): every runtime {brand} can download, per kind, version, OS and CPU,
// with the exact size and SHA-256 of its download. It ships inside the signed app, so it is the trust root: nothing
// asks an upstream for "latest", and a download is used only when its bytes match. scripts/runtimes-pin.mjs writes the
// entries (PR 3); the renderer only ever names a kind and a version.

export const ARCHIVE_KINDS = ['tar.gz', 'tar.xz', 'zip'] as const;
export type ArchiveKind = (typeof ARCHIVE_KINDS)[number];

export interface ManifestEntry {
  kind: ManagedRuntimeKind;
  version: string;
  line: string; // what a site's constraint matches: '8.4', '24'
  os: 'darwin' | 'win32' | 'linux';
  arch: 'arm64' | 'x64';
  url: string;
  hosts: string[]; // the url's host and every host it redirects through; nothing else is reachable during the install
  size: number; // the download's exact size in bytes
  sha256: string;
  archive: ArchiveKind;
  strip: number; // leading folders to drop
  bin: string; // the main executable, relative to the runtime folder
  unpackedMax: number; // bytes; extraction stops past it
  licence: string; // SPDX id
  upstream: { checksums: string | null; signature: 'gpg' | 'cosign' | 'authenticode' | null };
  signer?: string; // Windows: the O= of the Authenticode subject that must sign `bin`
}

/** A relative path inside the runtime folder: forward slashes, no `..`, nothing absolute. */
export function isInsidePath(relative: string): boolean {
  return (
    relative !== '' &&
    !relative.includes('\\') &&
    !relative.includes('\0') &&
    !relative.startsWith('/') &&
    !/^[A-Za-z]:/.test(relative) &&
    relative.split('/').every((segment) => segment !== '..')
  );
}

const MAX_DOWNLOAD = 2 * 1024 ** 3;
const MAX_UNPACKED = 8 * 1024 ** 3;

function entrySchema(allowLoopback: boolean) {
  const host = allowLoopback
    ? z.union([DownloadHostSchema, z.string().refine(isLoopback, 'A loopback host')])
    : DownloadHostSchema;
  return z
    .strictObject({
      kind: ManagedRuntimeKindSchema,
      version: ManagedVersionSchema,
      line: ManagedVersionSchema,
      os: z.enum(['darwin', 'win32', 'linux']),
      arch: z.enum(['arm64', 'x64']),
      url: z.url().max(2048),
      hosts: z.array(host).min(1).max(8),
      size: z.number().int().min(1).max(MAX_DOWNLOAD),
      sha256: z.string().regex(/^[0-9a-f]{64}$/),
      archive: z.enum(ARCHIVE_KINDS),
      strip: z.number().int().min(0).max(3),
      bin: z.string().max(256).refine(isInsidePath, 'A path inside the runtime folder'),
      unpackedMax: z.number().int().min(1).max(MAX_UNPACKED),
      licence: z.string().min(1).max(64),
      upstream: z.strictObject({
        checksums: z.url().max(2048).nullable(),
        signature: z.enum(['gpg', 'cosign', 'authenticode']).nullable(),
      }),
      signer: z.string().min(1).max(128).optional(),
    })
    .superRefine((entry, ctx) => {
      const url = new URL(entry.url);
      const local = allowLoopback && isLoopback(url.hostname);
      if (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))
        ctx.addIssue({ code: 'custom', path: ['url'], message: 'Downloads use https' });
      if (url.username !== '' || url.password !== '')
        ctx.addIssue({ code: 'custom', path: ['url'], message: 'A URL with credentials in it' });
      if (!entry.hosts.includes(url.hostname))
        ctx.addIssue({ code: 'custom', path: ['hosts'], message: 'The URL’s host must be one of the hosts' });
      if (entry.unpackedMax < entry.size)
        ctx.addIssue({ code: 'custom', path: ['unpackedMax'], message: 'Smaller than the download' });
      // Only Linux ships `xz` (the #331 note): macOS and Windows builds come as tar.gz or zip.
      if (entry.archive === 'tar.xz' && entry.os !== 'linux')
        ctx.addIssue({ code: 'custom', path: ['archive'], message: 'Only Linux has xz to unpack a tar.xz' });
      if (entry.signer !== undefined && entry.os !== 'win32')
        ctx.addIssue({
          code: 'custom',
          path: ['signer'],
          message: 'Only Windows builds are Authenticode-signed',
        });
    });
}

/** Parses manifest entries; `allowLoopback` (tests only) lets a loopback http server stand in for the hosts. */
export function loadManifest(json: unknown, options: { allowLoopback?: boolean } = {}): ManifestEntry[] {
  const entries = z
    .array(entrySchema(options.allowLoopback === true))
    .max(1024)
    .parse(json) as ManifestEntry[];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `${entry.kind}@${entry.version}/${entry.os}-${entry.arch}`;
    if (seen.has(key)) throw new Error(`The manifest lists ${key} twice`);
    seen.add(key);
  }
  return entries;
}

/** The shipped manifest. */
export const MANIFEST: readonly ManifestEntry[] = loadManifest(MANIFEST_JSON);

/** The entry for this kind and version on this OS and CPU, if the manifest has one. */
export function entryFor(
  manifest: readonly ManifestEntry[],
  kind: ManagedRuntimeKind,
  version: string,
  platform: NodeJS.Platform,
  arch: string,
): ManifestEntry | null {
  return (
    manifest.find(
      (entry) =>
        entry.kind === kind && entry.version === version && entry.os === platform && entry.arch === arch,
    ) ?? null
  );
}
