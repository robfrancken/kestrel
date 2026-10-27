import path from 'node:path';

import type { SystemStep } from '@suite/contracts';

import { sha256, type ElevationOutcome } from './elevate';

// The steps of a system change that need no admin (sites Phase 3 plan §3.2.3, WP 13.16d): trusting the CA in the
// user's own keychain or root store, and adding it to the user's NSS databases. They run as the user, in order, after
// the elevated script. Commands are argv, never a shell; the OS may show its own dialog (macOS's password for trust
// settings, Windows' security warning), and a cancel there is `cancelled`. The only file they may write is the user's
// copy of the root, `<dataDir>/sites/ca-<fingerprint>.pem`, which the same change removes, also after a failure.

export interface UserStepDeps {
  platform: NodeJS.Platform;
  dataDir: string;
  /** Runs a command as the user: its exit code (null when it didn't run) and stderr. */
  run(argv: readonly string[]): Promise<{ code: number | null; stderr: string }>;
  write(file: string, content: string): Promise<void>;
  /** The file's text, or null when it is missing. */
  read(file: string): Promise<string | null>;
  remove(file: string): Promise<void>;
}

/** What macOS's security says when the user cancels its authorization dialog. */
const CANCELLED = /cancel(?:l)?ed by the user/i;
/** certutil's exit code when the user cancels Windows' warning: HRESULT 0x800704C7 (ERROR_CANCELLED), either sign. */
const WINDOWS_CANCELLED = new Set([0x800704c7, 0x800704c7 | 0]);
const cancelled = (result: { code: number | null; stderr: string }): boolean =>
  (result.code !== null && WINDOWS_CANCELLED.has(result.code)) || CANCELLED.test(result.stderr);

/** The user's copy of the root, and nothing else, may be written or removed by a user step. */
export function isUserCaFile(platform: NodeJS.Platform, dataDir: string, file: string): boolean {
  const paths = platform === 'win32' ? path.win32 : path.posix;
  return (
    paths.dirname(file) === paths.join(dataDir, 'sites') &&
    /^ca-[0-9a-f]{64}\.pem$/.test(paths.basename(file))
  );
}

export async function runUserSteps(
  steps: readonly SystemStep[],
  deps: UserStepDeps,
): Promise<ElevationOutcome> {
  const user = steps.filter((step) => !step.admin);
  for (const step of user)
    if (step.action !== 'run' && !isUserCaFile(deps.platform, deps.dataDir, step.path)) return 'failed';
  /** After a failure, the copies the change wrote still go. */
  const cleanUp = async (from: number) => {
    for (const later of user.slice(from))
      if (later.action === 'removeFile') await deps.remove(later.path).catch(() => undefined);
  };
  for (const [index, step] of user.entries()) {
    try {
      if (step.action === 'writeFile') await deps.write(step.path, step.content);
      else if (step.action === 'removeFile') {
        const current = await deps.read(step.path);
        if (current !== null && sha256(current) !== step.expectSha256) return 'changedOutside';
        if (current !== null) await deps.remove(step.path);
      } else if (step.action === 'run') {
        const result = await deps.run(step.argv);
        if (result.code !== 0) {
          await cleanUp(index + 1);
          return cancelled(result) ? 'cancelled' : 'failed';
        }
      } else return 'failed';
    } catch {
      await cleanUp(index + 1);
      return 'failed';
    }
  }
  return 'done';
}
