import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, mkdir, readdir, readFile, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isSuiteError, type SettingKey, type SystemChangeKind } from '@suite/contracts';
import { listenLoopback, listenLoopbackDns, type DnsListener } from '@suite/egress';

import { runtimeInternals } from '#core/runtime/internals';
import { childEnv } from '#core/runtimes';
import type { CoreServices } from '#core/services';
import type { SiteCa } from './ca';
import { systemPaths, systemService, type SystemService } from './changes';
import { runElevated, type ElevationRunner } from './elevate';
import { runUserSteps } from './user';

// The system-change engine on this computer (sites Phase 3 plan §3.2): system files read as the user, the elevation
// commands run as argv with a clean environment, the provision rung, and the `.test` responder on 127.0.0.1. The OS
// prompt can wait on the user for a while, so a run may take minutes; its stderr is read only to tell a cancel from a
// failure, and goes nowhere else. WP 13.16d adds the user's own steps and read-back commands (trust), the NSS
// databases in the user's home, the ports probe and the two port settings.

/** How long an OS prompt may wait for the user. */
const ELEVATION_TIMEOUT_MS = 10 * 60 * 1000;

const runWaitingOnPrompt: ElevationRunner = (file, args) =>
  new Promise((resolve) => {
    execFile(
      file,
      [...args],
      { env: childEnv(), windowsHide: true, timeout: ELEVATION_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
      (error, _stdout, stderr) => {
        const failure = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        resolve({
          code: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
          stderr: String(stderr).slice(0, 4096),
          missing: failure?.code === 'ENOENT',
        });
      },
    );
  });

/** A read-only command as the user: trust read back from its store. Never elevated; a minute at most. */
const query = (argv: readonly string[]): Promise<{ code: number | null; stdout: string }> =>
  new Promise((resolve) => {
    const [file, ...args] = argv;
    execFile(
      file!,
      args,
      { env: childEnv(), windowsHide: true, timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout) => {
        const failure = error as (NodeJS.ErrnoException & { code?: number | string }) | null;
        resolve({
          code: failure ? (typeof failure.code === 'number' ? failure.code : null) : 0,
          stdout: String(stdout),
        });
      },
    );
  });

/**
 * The user's NSS databases holding cert9.db, 64 at most: Chromium's ~/.pki/nssdb (the snap's too) and each Firefox
 * profile (the snap's and the Flatpak's too).
 */
export async function nssDatabases(home: string): Promise<string[]> {
  const hasDb = (dir: string) =>
    lstat(path.join(dir, 'cert9.db')).then(
      (stat) => stat.isFile(),
      () => false,
    );
  const profiles = async (root: string) =>
    (await readdir(root, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(root, entry.name));
  const candidates = [
    path.join(home, '.pki', 'nssdb'),
    path.join(home, 'snap', 'chromium', 'current', '.pki', 'nssdb'),
    ...(await profiles(path.join(home, '.mozilla', 'firefox'))),
    ...(await profiles(path.join(home, 'snap', 'firefox', 'common', '.mozilla', 'firefox'))),
    ...(await profiles(path.join(home, '.var', 'app', 'org.mozilla.firefox', '.mozilla', 'firefox'))),
  ];
  const found: string[] = [];
  for (const dir of candidates) if (found.length < 64 && (await hasDb(dir))) found.push(dir);
  return found;
}

/** Whether a loopback port can be listened on now: the probe closes at once. */
async function portFree(port: number): Promise<boolean> {
  try {
    const listener = await listenLoopback((socket) => socket.destroy(), port);
    await listener.close();
    return true;
  } catch {
    return false;
  }
}

const executable = (file: string): Promise<boolean> =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

/** The system-change engine for `core`; `changed` tells every window and re-routes every site. */
export function createSystemService(
  core: CoreServices,
  platform: NodeJS.Platform,
  ca: Pick<SiteCa, 'ensure' | 'destroy'>,
  changed: (kind: SystemChangeKind) => void,
): SystemService {
  const internals = runtimeInternals(core);
  let responder: DnsListener | null = null;
  const home = os.homedir();
  const { dataDir } = core.paths;
  const setSetting = (key: SettingKey, value: number) => {
    const settings = core.store.settings.set(key, value);
    core.events.broadcast('settings.changed', { settings, keys: [key] });
  };
  return systemService({
    store: core.store,
    platform,
    // Missing is null; anything else (EACCES, EISDIR) throws, so it is never taken for a missing file.
    read: (file) =>
      readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      }),
    probe: {
      resolvConf: () => realpath('/etc/resolv.conf').catch(() => null),
      resolvectl: async () => (await executable('/usr/bin/resolvectl')) || executable('/bin/resolvectl'),
      pkexec: () => executable('/usr/bin/pkexec'),
      exists: (file) =>
        access(file).then(
          () => true,
          () => false,
        ),
      nssDatabases: () => nssDatabases(home),
      portFree,
    },
    elevate: (steps, prompt) =>
      runElevated(steps, { platform, prompt, run: runWaitingOnPrompt, allowedPaths: systemPaths(platform) }),
    runUser: (steps) =>
      runUserSteps(steps, {
        platform,
        dataDir,
        run: async (argv) => {
          const [file, ...args] = argv;
          const result = await runWaitingOnPrompt(file!, args);
          return { code: result.missing ? null : result.code, stderr: result.stderr };
        },
        // A copy left by a run cut short goes first; the new one is created, never written through a link.
        async write(file, content) {
          await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
          await rm(file, { force: true });
          await writeFile(file, content, { mode: 0o600, flag: 'wx' });
        },
        read: (file) =>
          readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
            if (error.code === 'ENOENT') return null;
            throw error;
          }),
        remove: (file) => unlink(file),
      }),
    command: query,
    ca: {
      stored: () => {
        const row = core.store.siteCa.get();
        return row === null ? null : { fingerprint: row.fingerprint, rootPem: row.rootPem };
      },
      ensure: () => ca.ensure(),
      destroy: () => ca.destroy(),
    },
    secretsWeak: async () => (await core.main.main.secrets.status()).weak,
    setPorts(router, https) {
      setSetting('sites.routerPort', router);
      setSetting('sites.httpsPort', https);
    },
    home,
    dataDir,
    approve: (request, origin, signal) => internals.protection.requireApproval(request, origin, signal),
    responder: {
      async start(port) {
        if (responder?.port === port) return;
        await responder?.close();
        responder = null;
        try {
          responder = await listenLoopbackDns(port, { suffix: 'test' });
        } catch (error) {
          core.logger.warn('The .test responder could not listen', {
            port,
            code: isSuiteError(error) ? error.code : (error as NodeJS.ErrnoException).code,
          });
        }
      },
      async stop() {
        const current = responder;
        responder = null;
        await current?.close();
      },
    },
    changed,
    now: () => new Date(),
  });
}
