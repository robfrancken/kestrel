import { existsSync } from 'node:fs';
import path from 'node:path';

import type { DriverDescriptor } from '@suite/driver-api';

import type { Logger } from '#core/services';
import { createExternalDescriptor } from './adapter/descriptor';
import { currentPlatform, discoverExternalDrivers } from './discovery';
import { createDriverHost, type DriverHost } from './host';
import { verifyBinary } from './launch';
import { RELAY_SOCKETS_MAX } from './limits';
import { openRelay } from './relay';
import { addClaims, claimClash, createClaims } from '#core/server/drivers';

// External drivers at start (WP 5.1 §3.1, §3.2): discovery reads `<dataDir>/drivers` once, and each driver it lists
// gets a host (nothing starts yet) and, for each of its engines, a descriptor the driver registry takes like a built-in
// one. Its sessions reach the network through the relay. `stop` stops every running driver, at the core's close.

export interface ExternalDrivers {
  descriptors: DriverDescriptor[];
  stop(): Promise<void>;
  /** Kills every running driver now, without waiting: the core is about to exit (review of #493, H2). */
  killAll(): void;
}

export function loadExternalDrivers(opts: {
  dataDir: string;
  /** The built-in drivers, whose engines, URL schemes and file extensions no external driver may claim. */
  builtins: readonly DriverDescriptor[];
  logger: Logger;
}): ExternalDrivers {
  const driversDir = path.join(opts.dataDir, 'drivers');
  if (!existsSync(driversDir))
    return { descriptors: [], stop: () => Promise.resolve(), killAll: () => undefined };
  const { logger } = opts;
  const hosts: DriverHost[] = [];
  const descriptors: DriverDescriptor[] = [];
  const found = discoverExternalDrivers({
    driversDir,
    platform: currentPlatform(),
    builtins: opts.builtins.map((descriptor) => descriptor.info),
    logger,
  });
  // The registry's own rule, checked here so that only a built-in driver can make it throw at start (review of #493,
  // H1): a driver whose engines would clash with one registered already, or with each other, is skipped whole.
  const claims = createClaims(opts.builtins.map((descriptor) => descriptor.info));
  for (const { manifest, launch, unavailable } of found) {
    const meta = { driverId: manifest.id, version: manifest.version };
    const own = createClaims();
    let clash: string | null = null;
    for (const { info } of manifest.engines) {
      clash ??= claimClash(claims, info) ?? claimClash(own, info);
      addClaims(own, info);
    }
    if (clash !== null) {
      logger.warn('Skipping an external driver', { ...meta, reason: clash });
      continue;
    }
    for (const { info } of manifest.engines) addClaims(claims, info);
    const host = createDriverHost(
      {
        ...meta,
        displayName: manifest.engines[0]?.info.displayName ?? manifest.name,
        engines: manifest.engines.map((engine) => engine.info.engine),
        launch,
        unavailable,
      },
      { logger, verify: verifyBinary },
    );
    hosts.push(host);
    for (const engine of manifest.engines)
      descriptors.push(
        createExternalDescriptor(engine, host, meta, {
          openRelay: (params) => openRelay(params, { maxSockets: RELAY_SOCKETS_MAX, logger }),
        }),
      );
    logger.info('Found an external driver', {
      ...meta,
      engines: manifest.engines.map((engine) => engine.info.engine),
      ...(unavailable ? { unavailable: unavailable.reason } : {}),
    });
  }
  return {
    descriptors,
    async stop() {
      await Promise.all(hosts.map((host) => host.stop()));
    },
    killAll() {
      for (const host of hosts) host.killAll();
    },
  };
}
