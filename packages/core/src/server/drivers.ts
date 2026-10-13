import { suiteError } from '@suite/contracts';
import type { DriverDescriptor } from '@suite/driver-api';

import type { DriverRegistry } from '../services';
import type {} from './glob';

/** A file in src/drivers/ default-exports one descriptor, or several for a package with more than one engine. */
export type DriverModule = { default?: DriverDescriptor | DriverDescriptor[] };

/** The built-in drivers: every file in src/drivers/, found at build time (spec 01 §3.2). */
export function loadBuiltinDrivers(): DriverDescriptor[] {
  return collectDrivers(import.meta.glob<DriverModule>('../drivers/*.ts', { eager: true }));
}

export function collectDrivers(modules: Record<string, DriverModule>): DriverDescriptor[] {
  return Object.entries(modules)
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([path, module]) => {
      if (!module.default) throw suiteError('INTERNAL', `Driver file ${path} has no default export`);
      return Array.isArray(module.default) ? module.default : [module.default];
    });
}

/** The driver registry (spec 02 §6.3). Throws at startup when two drivers claim the same engine id. */
export function createDriverRegistry(descriptors: DriverDescriptor[]): DriverRegistry {
  const byEngine = new Map<string, DriverDescriptor>();
  for (const descriptor of descriptors) {
    const { engine } = descriptor.info;
    if (byEngine.has(engine)) throw suiteError('INTERNAL', `Two drivers register engine "${engine}"`);
    byEngine.set(engine, descriptor);
  }
  return {
    list: () => [...byEngine.values()].map((d) => structuredClone(d.info)),
    get(engine) {
      const descriptor = byEngine.get(engine);
      if (!descriptor) throw suiteError('UNSUPPORTED', `No driver for engine "${engine}"`);
      return descriptor;
    },
  };
}
