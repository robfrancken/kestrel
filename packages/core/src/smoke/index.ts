import { suiteError } from '@suite/contracts';

import type { SmokeRunners } from './registry';

// The smoke runners the build found (deploy Phase 4 plan §3.1.3): `applets/<id>/smoke.ts`, as release gates are found.
// Kept apart from registry.ts, which the runners import, so the build-time imports of the glob form no cycle.

export { defineSmokeRunners } from './registry';
export type { SmokeCodeOutcome, SmokeCodeRequest, SmokeCodeRunner, SmokeRunners } from './registry';

export type SmokeModule = { default?: SmokeRunners };

/** The runner modules in src/applets/<id>/smoke.ts, found at build time. */
export function loadSmokeModules(): Record<string, SmokeModule> {
  return import.meta.glob<SmokeModule>('../applets/*/smoke.ts', { eager: true });
}

/** The runners of `modules` together; INTERNAL for a file without any, or two that run code (a build mistake). */
export function collectSmokeRunners(modules: Record<string, SmokeModule>): SmokeRunners {
  const runners: SmokeRunners = {};
  for (const [file, module] of Object.entries(modules)) {
    const found = module.default;
    if (!found) throw suiteError('INTERNAL', `${file} exports no smoke runners`);
    if (found.code) {
      if (runners.code) throw suiteError('INTERNAL', `Two smoke runners run code: ${file} is the second`);
      runners.code = found.code;
    }
  }
  return runners;
}

let discovered: SmokeRunners | null = null;

/** Every smoke runner the build found. */
export function smokeRunners(): SmokeRunners {
  discovered ??= collectSmokeRunners(loadSmokeModules());
  return discovered;
}
