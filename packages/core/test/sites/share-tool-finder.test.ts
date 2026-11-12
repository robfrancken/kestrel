import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runtimeDir, writeMarker } from '#core/runtimes/managed/layout';
import { toolFinder } from '#core/applets/sites/shares/tunnels';
import { tempFolders } from '../runtimes/managed/fixtures';

// Which cloudflared a Cloudflare share runs (sites 13.18, Q13): {brand}'s managed build once it is downloaded, the
// newest if there are several; else the user's own on PATH. ngrok and Expose are only ever the user's own.

const folders = tempFolders();
afterEach(() => {
  vi.unstubAllEnvs();
  folders.cleanup();
});

/** A folder put first on PATH, holding a `cloudflared` that prints `version`. */
function onPath(version: string): string {
  const dir = folders.make();
  const file = path.join(dir, 'cloudflared');
  writeFileSync(file, `#!/bin/sh\necho "cloudflared version ${version} (built 2026-01-01)"\n`);
  chmodSync(file, 0o755);
  vi.stubEnv('PATH', `${dir}${path.delimiter}${process.env.PATH ?? ''}`);
  return file;
}

async function installManaged(dataDir: string, version: string): Promise<string> {
  const dir = runtimeDir(dataDir, 'cloudflared', version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'cloudflared'), '');
  await writeMarker(dir, { sha256: 'a'.repeat(64), size: 1, bin: 'cloudflared', installedAt: '' });
  return path.join(dir, 'cloudflared');
}

describe.skipIf(process.platform === 'win32')('the share tool finder', () => {
  it('runs the user’s own cloudflared from PATH while none is downloaded', async () => {
    const own = onPath('2025.1.0');
    const find = toolFinder(folders.make(), process.platform);
    expect(await find('cloudflare')).toEqual({ binary: own, version: '2025.1.0', managed: false });
  });

  it('runs the newest managed cloudflared once downloaded, ahead of one on PATH', async () => {
    onPath('2025.1.0');
    const dataDir = folders.make();
    await installManaged(dataDir, '2026.9.1');
    const newest = await installManaged(dataDir, '2026.10.7');
    const find = toolFinder(dataDir, process.platform);
    expect(await find('cloudflare')).toEqual({ binary: newest, version: '2026.10.7', managed: true });
  });

  it('never offers a managed build for ngrok or Expose', async () => {
    const dataDir = folders.make();
    await installManaged(dataDir, '2026.10.7');
    vi.stubEnv('PATH', folders.make());
    const found = await toolFinder(dataDir, process.platform)('ngrok');
    expect(found?.managed ?? false).toBe(false);
  });
});
