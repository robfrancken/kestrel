import { suiteError } from '@suite/contracts';

import type { CoreServices } from '#core/services';
import { createReleaseGates, type ReleaseGateProvider, type ReleaseGates } from './registry';

// The release gates the build found (review Phase 2 plan §3.7): `applets/<id>/release-gate.ts`, as handlers are found.
// Kept apart from registry.ts, which the providers import, so the build-time imports of the glob form no cycle.

export { defineReleaseGate, RELEASE_GATE_TIMEOUT_MS } from './registry';
export type { ReleaseGateContext, ReleaseGateProvider, ReleaseGates } from './registry';

export type GateModule = { default?: ReleaseGateProvider };

/** The provider modules in src/applets/<id>/release-gate.ts, found at build time. */
export function loadReleaseGateModules(): Record<string, GateModule> {
  return import.meta.glob<GateModule>('../applets/*/release-gate.ts', { eager: true });
}

/** The providers of `modules`; INTERNAL for a file without one, or two with one id (a build mistake). */
export function collectReleaseGates(modules: Record<string, GateModule>): ReleaseGateProvider[] {
  const found = new Map<string, string>();
  return Object.entries(modules).map(([file, module]) => {
    const provider = module.default;
    if (!provider) throw suiteError('INTERNAL', `${file} exports no release gate`);
    const existing = found.get(provider.id);
    if (existing)
      throw suiteError(
        'INTERNAL',
        `Release gate ${provider.id} is defined twice: in ${existing} and ${file}`,
      );
    found.set(provider.id, file);
    return provider;
  });
}

let discovered: ReleaseGateProvider[] | null = null;

/** The registry over every provider the build found; its check never throws. */
export function releaseGates(services: CoreServices): ReleaseGates {
  discovered ??= collectReleaseGates(loadReleaseGateModules());
  return createReleaseGates(discovered, services);
}
