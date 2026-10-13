import { execFileSync } from 'node:child_process';

import type { CoreEventName, CoreEvents } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { describe, it } from 'vitest';

import { createTarget, selectedTargets, type Target, type TargetName } from './targets';

// The RPC contract harness (WP 0.2 item 9, spec 04 §1). A file `test/contract/<namespace>.contract.ts` calls
// `contract()` once; every case runs against each target with a fresh instance, through the typed client.

export type { TargetName } from './targets';

export interface ContractContext {
  /** A window connected to a fresh instance of the target. */
  readonly core: CoreClient;
  readonly target: TargetName;
  /** Connects another window to the same instance. */
  readonly openWindow: (windowId?: string) => CoreClient;
}

export interface CaseOptions {
  /**
   * The WP that will implement this case in the core. Until then the case runs only against the mock; that WP
   * removes the option (spec 0.2 item 9).
   */
  mockOnly?: string;
  /** A tool the case needs on this machine to run against the core: without it, the core target is skipped. */
  coreNeeds?: 'php';
  /** Per-case timeout in ms; default Vitest's. */
  timeout?: number;
}

export interface ContractApi {
  /** Declares one case. */
  readonly test: (name: string, run: (ctx: ContractContext) => Promise<void>, options?: CaseOptions) => void;
}

const found = new Map<string, boolean>();

/** Whether `tool` runs from PATH (asked once per tool). */
function onPath(tool: 'php'): boolean {
  let ok = found.get(tool);
  if (ok === undefined) {
    try {
      execFileSync(tool, ['-r', 'echo 1;'], { stdio: 'ignore', timeout: 5000 });
      ok = true;
    } catch {
      ok = false;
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
            it.skip(`${name} (needs ${options.coreNeeds} on PATH)`, () => undefined);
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
                });
              } finally {
                instance.close();
              }
            },
            options.timeout,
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
