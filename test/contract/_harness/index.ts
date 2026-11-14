import { execFileSync } from 'node:child_process';
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';

import type { CoreEventName, CoreEvents } from '@suite/contracts';
import type { FileGrantAccess } from '@suite/core';
import type { CoreClient } from '@suite/rpc';
import { describe, it } from 'vitest';

import { chooseFilesFor, createTarget, selectedTargets, type Target, type TargetName } from './targets';

// The RPC contract harness (WP 0.2 item 9, spec 04 §1). A file `test/contract/<namespace>.contract.ts` calls
// `contract()` once; every case runs against each target with a fresh instance, through the typed client.

export type { TargetName } from './targets';

/** The user chose `dir` for a Project or a code run in a folder dialog (ROB-121); a no-op on the mock. Returns `dir`. */
export async function chosenFolder(core: CoreClient, dir: string): Promise<string> {
  await chooseFilesFor(core)([dir], 'project');
  return dir;
}

export interface ContractContext {
  /** A window connected to a fresh instance of the target. */
  readonly core: CoreClient;
  readonly target: TargetName;
  /** Connects another window to the same instance. */
  readonly openWindow: (windowId?: string) => CoreClient;
  /**
   * The user chose these files in one of main's dialogs; a no-op on the mock. `sql` (the default): the SQL file
   * dialogs (ROB-89); `read`, `write`, `folder`: an open, save or directory dialog with `grant` (ROB-99); `import`,
   * `database`, `key`, `project`: a dialog that said what the file is for (ROB-121).
   */
  readonly chooseFiles: (paths: readonly string[], access?: FileGrantAccess) => Promise<void>;
}

export interface CaseOptions {
  /**
   * The WP that will implement this case in the core. Until then the case runs only against the mock; that WP
   * removes the option (spec 0.2 item 9).
   */
  mockOnly?: string;
  /** A tool the case needs on this machine to run against the core: without it, the core target is skipped. */
  coreNeeds?: 'php';
  /** The least time the case gets, in ms, on each target; the target's default (DEFAULT_TIMEOUT_MS) when that is longer. */
  timeout?: number;
}

/**
 * Each target's case timeout, in ms. The core starts processes and opens real databases, and on a loaded machine's dev
 * run its cases outlasted Vitest's 5 s though each passed alone; the mock answers in memory.
 */
export const DEFAULT_TIMEOUT_MS: Readonly<Record<TargetName, number>> = { mock: 5_000, core: 20_000 };

/** A case's timeout on `target`: its own `timeout` when that is longer than the target's default. */
export function caseTimeout(target: TargetName, timeout?: number): number {
  return Math.max(DEFAULT_TIMEOUT_MS[target], timeout ?? 0);
}

export interface ContractApi {
  /** Declares one case. */
  readonly test: (name: string, run: (ctx: ContractContext) => Promise<void>, options?: CaseOptions) => void;
}

const found = new Map<string, boolean>();

/** Whether `file` starts with `#!`: a script, which may hand the command to a container (Lerd's `php` does). */
function isScript(file: string): boolean {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(2);
    return readSync(fd, head, 0, 2, 0) === 2 && head.toString('latin1') === '#!';
  } finally {
    closeSync(fd);
  }
}

/**
 * The first program named `tool` in PATH's absolute folders that isn't a script, or null. A script is passed over
 * without running it: the core never runs a wrapper (local sites design §6.1), and running Lerd's `php` starts a
 * container. Herd's shim is a script too, so the probe falls back to the next php.
 */
export function binaryOnPath(tool: string, pathEnv = process.env['PATH'] ?? ''): string | null {
  const name = process.platform === 'win32' ? `${tool}.exe` : tool;
  for (const dir of pathEnv.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, constants.X_OK);
      if (!isScript(file)) return file;
    } catch {
      // not there, or not a program
    }
  }
  return null;
}

/**
 * Whether `tool` on PATH is usable by the core (asked once per tool). For php that means the first php that isn't a
 * script (binaryOnPath) runs a script from a fresh temp folder and reports a PHP_BINARY that exists on this machine:
 * the core runs php only through detection, which passes over wrappers too. The core's own PHP suites run `php` by
 * name, so their probe judges what that name resolves to instead (packages/core/test/code/php.ts, usablePhp).
 */
function onPath(tool: 'php'): boolean {
  let ok = found.get(tool);
  if (ok === undefined) {
    const folder = mkdtempSync(join(tmpdir(), 'suite-php-probe-'));
    try {
      const program = binaryOnPath(tool);
      const file = join(folder, 'probe.php');
      writeFileSync(file, '<?php echo PHP_BINARY;');
      const binary =
        program === null ? '' : execFileSync(program, [file], { encoding: 'utf8', timeout: 10_000 }).trim();
      ok = binary !== '' && existsSync(binary);
    } catch {
      ok = false;
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
    found.set(tool, ok);
  }
  return ok;
}

/** Registers a namespace's contract cases for every selected target. */
export function contract(namespace: string, define: (api: ContractApi) => void): void {
  for (const target of selectedTargets()) {
    describe(`${namespace} [${target}]`, () => {
      define({
        test: (name, run, options = {}) => {
          if (target === 'core' && options.mockOnly !== undefined) {
            it.skip(`${name} (mock only until WP ${options.mockOnly})`, () => undefined);
            return;
          }
          if (target === 'core' && options.coreNeeds !== undefined && !onPath(options.coreNeeds)) {
            it.skip(`${name} (needs a usable ${options.coreNeeds} on PATH)`, () => undefined);
            return;
          }
          it(
            name,
            async () => {
              const instance: Target = createTarget(target);
              try {
                await run({
                  core: instance.openWindow(),
                  target,
                  openWindow: (id) => instance.openWindow(id),
                  chooseFiles: (paths, access) => instance.chooseFiles(paths, access),
                });
              } finally {
                instance.close();
              }
            },
            caseTimeout(target, options.timeout),
          );
        },
      });
    });
  }
}

/** Resolves with the next `event` the client receives, or rejects after `timeoutMs`. */
export function nextEvent<E extends CoreEventName>(
  core: CoreClient,
  event: E,
  timeoutMs = 2000,
): Promise<CoreEvents[E]> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(new Error(`No ${event} event within ${timeoutMs} ms`));
    }, timeoutMs);
    const off = core.on(event, (payload) => {
      clearTimeout(timer);
      off();
      resolve(payload as CoreEvents[E]);
    });
  });
}
