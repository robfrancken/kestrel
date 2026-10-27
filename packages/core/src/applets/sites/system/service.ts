import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, readFile, realpath } from 'node:fs/promises';

import { isSuiteError, type SystemChangeKind } from '@suite/contracts';
import { listenLoopbackDns, type DnsListener } from '@suite/egress';

import { runtimeInternals } from '#core/runtime/internals';
import { childEnv } from '#core/runtimes';
import type { CoreServices } from '#core/services';
import { systemService, type SystemService } from './changes';
import { runElevated, type ElevationRunner } from './elevate';
import { namesPaths } from './names';

// The system-change engine on this computer (sites Phase 3 plan §3.2): system files read as the user, the elevation
// commands run as argv with a clean environment, the provision rung, and the `.test` responder on 127.0.0.1. The OS
// prompt can wait on the user for a while, so a run may take minutes; its stderr is read only to tell a cancel from a
// failure, and goes nowhere else.

/** How long an OS prompt may wait for the user. */
const ELEVATION_TIMEOUT_MS = 10 * 60 * 1000;

const runPrivileged: ElevationRunner = (file, args) =>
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

const executable = (file: string): Promise<boolean> =>
  access(file, constants.X_OK).then(
    () => true,
    () => false,
  );

/** The system-change engine for `core`; `changed` tells every window and re-routes every site. */
export function createSystemService(
  core: CoreServices,
  platform: NodeJS.Platform,
  changed: (kind: SystemChangeKind) => void,
): SystemService {
  const internals = runtimeInternals(core);
  let responder: DnsListener | null = null;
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
    },
    elevate: (steps, prompt) =>
      runElevated(steps, { platform, prompt, run: runPrivileged, allowedPaths: namesPaths(platform) }),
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
