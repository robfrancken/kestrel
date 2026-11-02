import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createFakeDriver } from '@suite/driver-api';
import type { DriverManifest } from '@suite/driver-api/protocol';
import { build } from 'esbuild';

import { currentPlatform } from '#core/external-drivers/discovery';
import { claimsOf } from '#core/plugins/claims';
import type { AppStore, PluginInstallRecord } from '#core/store/types';
import { manifestFor } from '../memory-host';

// The fake driver installed as an external driver (WP 5.1 PR 6): fake-driver.ts bundled with esbuild into one script
// that starts with `#!/usr/bin/env node`, at `<dataDir>/drivers/<id>/<version>/bin/driver`, with a manifest naming its
// SHA-256 for this platform. Folders are 0755 and the binary 0755, so discovery trusts them. The bundle is built once
// per test file.

let bundled: Promise<Buffer> | null = null;

function bundle(): Promise<Buffer> {
  bundled ??= (async () => {
    const out = path.join(mkdtempSync(path.join(tmpdir(), 'suite-fake-driver-')), 'driver.js');
    await build({
      entryPoints: [path.join(import.meta.dirname, 'fake-driver.ts')],
      bundle: true,
      platform: 'node',
      format: 'cjs',
      target: 'node22',
      outfile: out,
      banner: { js: '#!/usr/bin/env node' },
      logLevel: 'silent',
    });
    return readFileSync(out);
  })();
  return bundled;
}

export interface InstallFakeOptions {
  /** Knobs for the fake driver (fake-driver.ts). */
  args?: string[];
  /** The driver id (fake-driver), version (0.1.0), engine (fake) and protocol (1.0). */
  id?: string;
  version?: string;
  engine?: string;
  protocol?: string;
  /** Manifest fields to change last. */
  manifest?: Partial<DriverManifest>;
  /**
   * WP 5.2: the store to write its install record into (as a file install), so a core's discovery trusts it. Without
   * one, the folder is a hand-copied driver, which a core lists `untrusted`.
   */
  store?: Pick<AppStore, 'pluginInstalls'>;
}

/** Installs the fake driver in `dataDir`'s drivers folder, and answers its version folder and manifest. */
export async function installFakeDriver(
  dataDir: string,
  opts: InstallFakeOptions = {},
): Promise<{ dir: string; binary: string; manifest: DriverManifest; record: PluginInstallRecord }> {
  const platform = currentPlatform();
  if (!platform) throw new Error('No driver binary can ship for this platform');
  const bytes = await bundle();
  const engine = opts.engine ?? 'fake';
  const base = manifestFor({ ...createFakeDriver({ engine }).descriptor.info, urlSchemes: [engine] });
  const manifest: DriverManifest = {
    ...base,
    id: opts.id ?? 'fake-driver',
    version: opts.version ?? '0.1.0',
    protocol: opts.protocol ?? '1.0',
    binaries: {
      [platform]: { path: 'bin/driver', sha256: createHash('sha256').update(bytes).digest('hex') },
    },
    ...(opts.args ? { args: [...opts.args, `--engine=${engine}`] } : { args: [`--engine=${engine}`] }),
    ...opts.manifest,
  };
  const driversDir = path.join(dataDir, 'drivers');
  const dir = path.join(driversDir, manifest.id, manifest.version);
  mkdirSync(path.join(dir, 'bin'), { recursive: true });
  for (const folder of [dataDir, driversDir, path.join(driversDir, manifest.id), dir, path.join(dir, 'bin')])
    chmodSync(folder, 0o755);
  const binary = path.join(dir, 'bin', 'driver');
  writeFileSync(binary, bytes);
  chmodSync(binary, 0o755);
  writeFileSync(path.join(dir, 'suite-driver.json'), JSON.stringify(manifest));
  const record: PluginInstallRecord = {
    driverId: manifest.id,
    version: manifest.version,
    manifestSha256: createHash('sha256')
      .update(readFileSync(path.join(dir, 'suite-driver.json')))
      .digest('hex'),
    archiveSha256: createHash('sha256').update(bytes).digest('hex'),
    source: 'file',
    keyId: null,
    publisher: null,
    claims: claimsOf(manifest),
    installedAt: new Date().toISOString(),
  };
  opts.store?.pluginInstalls.put(record);
  return { dir, binary, manifest, record };
}
