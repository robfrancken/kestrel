import { execFile } from 'node:child_process';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { processIdentity } from '#core/jobs/identity';
import { spawnInGroup } from '#core/jobs/process-tree';
import { childEnv } from '#core/runtimes';
import { installedRuntimes } from '#core/runtimes/managed';
import { readLines } from '#core/util/lines';
import type { SiteLogs } from '../logs';
import { findProgram } from '../view';
import type { SharesDeps, TunnelLauncher } from './service';
import { scrubTokens, TUNNELS } from './tools';

// The tunnel tools on this computer (sites Phase 3 plan §3.4): found in {brand}'s managed folder (cloudflared) or on
// PATH, run in their own process group as argv with a clean environment plus their token, and their output written
// to the site's share.log. Each line is also handed to the share for its public URL, and kept nowhere else.

/** A line longer than this is cut: a URL is far shorter. */
const MAX_LINE = 8 * 1024;
const VERSION_TIMEOUT_MS = 5_000;

/**
 * Runs a tool: its environment is the clean one without the variables `dropEnv` names, plus the tool's own; each line
 * of its output has its tokens scrubbed before it goes to share.log or to the share. Its identity is read once it
 * runs (Expose is a PHP script: the OS names it `php`), so the next start's clean-up knows it.
 */
export function launchTunnel(logs: Pick<SiteLogs, 'open'>, platform: NodeJS.Platform): TunnelLauncher {
  return async (launch, onLine) => {
    const log = await logs.open(launch.siteId, 'share');
    const base = Object.fromEntries(
      Object.entries(childEnv()).filter(([name]) => launch.dropEnv === null || !launch.dropEnv.test(name)),
    );
    const child = spawnInGroup(launch.file, launch.args, {
      env: { ...base, ...launch.env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('spawn', () => resolve());
        child.once('error', reject);
      });
      // Never a pid of 0: killing that would signal the core's own process group.
      if (child.pid === undefined || child.pid <= 0) throw new Error('The tool started without a process id');
    } catch (error) {
      child.kill();
      await log.close();
      throw error;
    }
    const pid = child.pid;
    child.on('error', () => undefined);
    const scrub = scrubTokens(
      Object.values(launch.env).filter((value): value is string => value !== undefined),
    );
    const emit = (line: string) => {
      const clean = scrub(line);
      void log.write(`${clean}\n`).catch(() => undefined);
      onLine(clean);
    };
    readLines(child.stdout, emit, MAX_LINE);
    readLines(child.stderr, emit, MAX_LINE);
    const exited = new Promise<number | null>((resolve) =>
      child.once('exit', (code) => {
        void log.close().catch(() => undefined);
        resolve(code);
      }),
    );
    const identity = await processIdentity(pid, platform).catch(() => null);
    return {
      pid,
      startedAt: (identity?.startedAt ?? new Date()).toISOString(),
      program: identity?.program ?? launch.file,
      exited,
    };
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

/** A tool's config (ngrok's, cloudflared's empty one), user-only, beside the site's logs; it holds no token. */
export function toolConfigs(dataDir: string): Pick<SharesDeps, 'writeConfig' | 'removeConfig'> {
  return {
    async writeConfig(siteId, name, content) {
      const folder = path.join(dataDir, 'sites', siteId);
      await mkdir(folder, { recursive: true, mode: 0o700 });
      const file = path.join(folder, `${name}.yml`);
      await writeFile(file, content, { mode: 0o600, flag: 'wx' });
      return file;
    },
    removeConfig: (file) => rm(file, { force: true }),
  };
}
