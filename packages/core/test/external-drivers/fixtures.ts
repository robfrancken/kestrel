import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import type { DriverManifest, DriverPlatform } from '@suite/driver-api/protocol';

import type { Logger } from '#core/services';

// Test fixtures for external driver discovery (WP 5.1 PR 3): driver-api's example manifest, folders under a
// temporary drivers folder, and a logger that keeps what it's told.

/** driver-api's example manifest (csv-files 0.1.0, engine csv). */
export const EXAMPLE_MANIFEST = JSON.parse(
  readFileSync(new URL('../../../driver-api/test/protocol/examples/manifest.json', import.meta.url), 'utf8'),
) as DriverManifest;

export const PLATFORM: DriverPlatform = 'darwin-arm64';
export const BINARY = 'bin/driver';
export const BINARY_BYTES = '#!/bin/sh\nexit 0\n';
export const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

export interface InstallOptions {
  /** Manifest fields to change (`binaries` defaults to one binary for PLATFORM at BINARY). */
  manifest?: Partial<DriverManifest>;
  /** The folder names, when they mustn't match the manifest. */
  idFolder?: string;
  versionFolder?: string;
  /** The binary's mode (0o755). */
  binaryMode?: number;
  /** Raw text for suite-driver.json instead of the manifest. */
  rawManifest?: string;
}

/** Writes `<root>/<id>/<version>/suite-driver.json` and its binary, and answers the version folder. */
export function install(root: string, options: InstallOptions = {}): string {
  const manifest: DriverManifest = {
    ...EXAMPLE_MANIFEST,
    binaries: { [PLATFORM]: { path: BINARY, sha256: sha256(BINARY_BYTES) } },
    ...options.manifest,
  };
  const idDir = path.join(root, options.idFolder ?? manifest.id);
  const dir = path.join(idDir, options.versionFolder ?? manifest.version);
  mkdirSync(path.join(dir, 'bin'), { recursive: true, mode: 0o755 });
  chmodSync(idDir, 0o755);
  chmodSync(dir, 0o755);
  writeFileSync(path.join(dir, 'suite-driver.json'), options.rawManifest ?? JSON.stringify(manifest));
  writeFileSync(path.join(dir, BINARY), BINARY_BYTES);
  chmodSync(path.join(dir, BINARY), options.binaryMode ?? 0o755);
  return dir;
}

/** A manifest whose one engine is `engine`, with its schemes and extensions. */
export function withEngine(
  engine: string,
  extra: { urlSchemes?: string[]; fileExtensions?: string[] } = {},
): Pick<DriverManifest, 'engines'> {
  const [first] = EXAMPLE_MANIFEST.engines;
  if (!first) throw new Error('The example manifest has no engine');
  return {
    engines: [
      {
        ...first,
        info: {
          ...first.info,
          engine,
          urlSchemes: extra.urlSchemes ?? [],
          fileExtensions: extra.fileExtensions ?? [],
        },
      },
    ],
  };
}

export function recordingLogger(): Logger & { lines: { level: string; message: string; fields?: object }[] } {
  const lines: { level: string; message: string; fields?: object }[] = [];
  const at =
    (level: string) =>
    (message: string, fields?: Record<string, unknown>): void => {
      lines.push({ level, message, ...(fields ? { fields } : {}) });
    };
  return { lines, error: at('error'), warn: at('warn'), info: at('info'), debug: at('debug') };
}
