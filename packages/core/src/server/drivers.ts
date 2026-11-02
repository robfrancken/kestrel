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

/** The engines, URL schemes and file extensions registered drivers claim, lower case. */
export interface DriverClaims {
  engines: Set<string>;
  schemes: Set<string>;
  extensions: Set<string>;
}

type Claimed = Pick<DriverDescriptor['info'], 'engine' | 'urlSchemes' | 'fileExtensions'>;

export function createClaims(infos: readonly Claimed[] = []): DriverClaims {
  const claims: DriverClaims = { engines: new Set(), schemes: new Set(), extensions: new Set() };
  for (const info of infos) addClaims(claims, info);
  return claims;
}

export function addClaims(claims: DriverClaims, info: Claimed): void {
  claims.engines.add(info.engine);
  for (const scheme of info.urlSchemes) claims.schemes.add(scheme.toLowerCase());
  for (const extension of info.fileExtensions) claims.extensions.add(extension.toLowerCase());
}

/**
 * Why `info` can't join drivers with these claims: an engine id, URL scheme or file extension one already claims, or
 * http, https or file. Null when it can. A URL or a file then routes to exactly one driver (WP 5.1, review of #482).
 */
export function claimClash(claims: DriverClaims, info: Claimed): string | null {
  if (claims.engines.has(info.engine)) return `Two drivers register engine "${info.engine}"`;
  for (const scheme of info.urlSchemes.map((value) => value.toLowerCase())) {
    if (RESERVED_SCHEMES.has(scheme))
      return `The ${info.engine} driver can’t claim the URL scheme "${scheme}"`;
    if (claims.schemes.has(scheme)) return `Two drivers claim the URL scheme "${scheme}"`;
  }
  for (const extension of info.fileExtensions.map((value) => value.toLowerCase()))
    if (claims.extensions.has(extension)) return `Two drivers claim the file extension "${extension}"`;
  return null;
}

/**
 * The driver registry (spec 02 §6.3). Throws at startup when two drivers claim the same engine id, URL scheme or file
 * extension, or one claims http, https or file (`claimClash`). External drivers are checked before they get here
 * (`loadExternalDrivers`), so only the built-in ones can make it throw.
 */
export interface RuntimeDriverRegistry extends DriverRegistry {
  /**
   * Replaces every external driver's descriptors (WP 5.2 plan §3.5): lookups see the change at once. INTERNAL when one
   * would take what a built-in claims (loadExternalDrivers skips such a driver first).
   */
  setExternal(descriptors: readonly DriverDescriptor[]): void;
}

export function createDriverRegistry(
  descriptors: DriverDescriptor[],
  externals: readonly DriverDescriptor[] = [],
): RuntimeDriverRegistry {
  let byEngine = new Map<string, DriverDescriptor>();
  const register = (external: readonly DriverDescriptor[]): void => {
    const next = new Map<string, DriverDescriptor>();
    const claims = createClaims();
    for (const descriptor of [...descriptors, ...external]) {
      const clash = claimClash(claims, descriptor.info);
      if (clash !== null) throw suiteError('INTERNAL', clash);
      addClaims(claims, descriptor.info);
      next.set(descriptor.info.engine, descriptor);
    }
    byEngine = next;
  };
  register(externals);
  return {
    list: () => [...byEngine.values()].map((d) => structuredClone(d.info)),
    get(engine) {
      const descriptor = byEngine.get(engine);
      if (!descriptor) throw suiteError('UNSUPPORTED', `No driver for engine "${engine}"`);
      return descriptor;
    },
    setExternal: register,
  };
}
