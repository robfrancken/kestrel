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

/** URL schemes no driver claims: a pasted web or file link is never a connection (review of #482, item 5). */
const RESERVED_SCHEMES = new Set(['http', 'https', 'file']);

/**
 * The driver registry (spec 02 §6.3). Throws at startup when two drivers claim the same engine id, URL scheme or file
 * extension, or one claims http, https or file: a URL or a file routes to exactly one driver (WP 5.1, review of #482).
 */
export function createDriverRegistry(descriptors: DriverDescriptor[]): DriverRegistry {
  const byEngine = new Map<string, DriverDescriptor>();
  const schemes = new Set<string>();
  const extensions = new Set<string>();
  for (const descriptor of descriptors) {
    const { engine, urlSchemes, fileExtensions } = descriptor.info;
    if (byEngine.has(engine)) throw suiteError('INTERNAL', `Two drivers register engine "${engine}"`);
    byEngine.set(engine, descriptor);
    for (const scheme of urlSchemes.map((value) => value.toLowerCase())) {
      if (RESERVED_SCHEMES.has(scheme))
        throw suiteError('INTERNAL', `The ${engine} driver can’t claim the URL scheme "${scheme}"`);
      if (schemes.has(scheme)) throw suiteError('INTERNAL', `Two drivers claim the URL scheme "${scheme}"`);
      schemes.add(scheme);
    }
    for (const extension of fileExtensions.map((value) => value.toLowerCase())) {
      if (extensions.has(extension))
        throw suiteError('INTERNAL', `Two drivers claim the file extension "${extension}"`);
      extensions.add(extension);
    }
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
