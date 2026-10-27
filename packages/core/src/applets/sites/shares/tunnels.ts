import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';

import { spawnInGroup } from '#core/jobs/process-tree';
import { childEnv } from '#core/runtimes';
import { installedRuntimes } from '#core/runtimes/managed';
import type { SiteLogs } from '../logs';
import { findProgram } from '../view';
import type { SharesDeps, TunnelLauncher } from './service';
import { TUNNELS } from './tools';

// The tunnel tools on this computer (sites Phase 3 plan §3.4): found in {brand}'s managed folder (cloudflared) or on
// PATH, run in their own process group as argv with a clean environment plus their token, and their output written
// to the site's share.log. Each line is also handed to the share for its public URL, and kept nowhere else.

/** A line longer than this is cut: a URL is far shorter. */
const MAX_LINE = 8 * 1024;
const VERSION_TIMEOUT_MS = 5_000;

export function launchTunnel(logs: Pick<SiteLogs, 'open'>): TunnelLauncher {
  return async (launch, onLine) => {
    const log = await logs.open(launch.siteId, 'share');
    const child = spawnInGroup(launch.file, launch.args, {
      env: { ...childEnv(), ...launch.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
      });
    } catch (error) {
      await log.close();
      throw error;
    }
    child.on('error', () => undefined);
    const read = (stream: Readable | null) => {
      let pending = '';
      stream?.on('data', (chunk: Buffer) => {
        void log.write(chunk).catch(() => undefined);
        pending += chunk.toString('utf8');
        const lines = pending.split(/\r?\n/);
        pending = (lines.pop() ?? '').slice(-MAX_LINE);
        for (const line of lines) onLine(line.slice(0, MAX_LINE));
      });
    };
    read(child.stdout);
    read(child.stderr);
    const exited = new Promise<number | null>((resolve) =>
      child.once('exit', (code) => {
        void log.close().catch(() => undefined);
        resolve(code);
      }),
    );
    return { pid: child.pid ?? 0, startedAt: new Date().toISOString(), program: launch.file, exited };
  };
}

/** `<tool> --version`'s first version number, or null. */
function versionOf(binary: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      binary,
      ['--version'],
      { env: childEnv(), timeout: VERSION_TIMEOUT_MS, windowsHide: true, maxBuffer: 64 * 1024 },
      (_error, stdout, stderr) => resolve(/\d+\.\d+(?:\.\d+)?/.exec(`${stdout}\n${stderr}`)?.[0] ?? null),
    );
  });
}

/** A tool: cloudflared from the managed folder first, else each on PATH; versions read once per binary. */
export function toolFinder(dataDir: string, platform: NodeJS.Platform): SharesDeps['findTool'] {
  const versions = new Map<string, Promise<string | null>>();
  return async (kind) => {
    if (kind === 'cloudflare') {
      const [managed] = (await installedRuntimes(dataDir).catch(() => []))
        .filter((runtime) => runtime.kind === 'cloudflared')
        .sort((a, b) => b.version.localeCompare(a.version, 'en', { numeric: true }));
      if (managed) return { binary: managed.bin, version: managed.version, managed: true };
    }
    for (const name of TUNNELS[kind].programs) {
      const binary = findProgram(name, childEnv(), platform);
      if (binary === null) continue;
      if (!versions.has(binary)) versions.set(binary, versionOf(binary));
      return { binary, version: (await versions.get(binary)) ?? null, managed: false };
    }
    return null;
  };
}

/** ngrok's config, user-only, beside the site's logs; it holds no token. */
export function toolConfigs(dataDir: string): Pick<SharesDeps, 'writeConfig' | 'removeConfig'> {
  return {
    async writeConfig(siteId, shareId, content) {
      const folder = path.join(dataDir, 'sites', siteId);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const file = path.join(folder, `ngrok-${shareId}.yml`);
      await writeFile(file, content, { mode: 0o600, flag: 'wx' });
      return file;
    },
    removeConfig: (file) => rm(file, { force: true }),
  };
}
