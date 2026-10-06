import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { _electron as electron, type ElectronApplication } from '@playwright/test';

import type { MainTestHooks } from '../src/main/test-hooks';
import { appEnv } from './app-env';

// Shared launcher for the desktop E2E tests: a fresh data directory, the built main entry, and the main process's
// test hooks (`globalThis.suiteMainTest`, present only with SUITE_TEST=1).

export const mainEntry = path.resolve(__dirname, '../out/main/index.js');

export function freshDataDir(): string {
  return mkdtempSync(path.join(tmpdir(), 'suite-e2e-'));
}

export function removeDataDir(dataDir: string): void {
  rmSync(dataDir, { recursive: true, force: true });
}

export function launch(
  dataDir: string,
  options: { testBuild?: boolean; args?: string[]; env?: Record<string, string> } = {},
): Promise<ElectronApplication> {
  return electron.launch({
    args: [mainEntry, ...(options.args ?? [])],
    env: { ...appEnv(dataDir, { testBuild: options.testBuild ?? true }), ...options.env },
  });
}

type HookName = keyof MainTestHooks;
type HookArgs<K extends HookName> = Parameters<MainTestHooks[K]>;
type HookResult<K extends HookName> = Awaited<ReturnType<MainTestHooks[K]>>;

/** Calls one of the main process's test hooks. */
export function mainHook<K extends HookName>(
  app: ElectronApplication,
  name: K,
  ...args: HookArgs<K>
): Promise<HookResult<K>> {
  return app.evaluate(
    async (_electron, [hook, hookArgs]) => {
      const hooks = (
        globalThis as unknown as { suiteMainTest?: Record<string, (...a: unknown[]) => unknown> }
      ).suiteMainTest;
      if (!hooks) throw new Error('The main process has no test hooks; launch with SUITE_TEST=1.');
      const fn = hooks[hook];
      if (!fn) throw new Error(`No main test hook "${hook}".`);
      return (await fn(...hookArgs)) as never;
    },
    [name, args] as [string, unknown[]],
  );
}
