import { existsSync } from 'node:fs';
import path from 'node:path';

import type { DriverDescriptor } from '@suite/driver-api';

import { processIdentity, type ProcessIdentity } from '#core/jobs/identity';
import type { Logger } from '#core/services';
import type { TrackedProcesses } from '#core/store/types';
import { createExternalDescriptor } from './adapter/descriptor';
import { currentPlatform, discoverExternalDrivers, type DiscoveryOptions } from './discovery';
import { createDriverHost, type DriverHost } from './host';
import { verifyBinary } from './launch';
import { RELAY_SOCKETS_MAX } from './limits';
import { openRelay } from './relay';
import { addClaims, claimClash, createClaims } from '#core/server/drivers';

// External drivers at start (WP 5.1 §3.1, §3.2): discovery reads `<dataDir>/drivers` once, and each driver it lists
// gets a host (nothing starts yet) and, for each of its engines, a descriptor the driver registry takes like a built-in
// one. Its sessions reach the network through the relay. `stop` stops every running driver, at the core's close.

export interface ExternalDrivers {
  /** Every external driver's descriptors now: one per engine, by driver id. */
  readonly descriptors: DriverDescriptor[];
  /**
   * Discovers again (WP 5.2 plan §3.5): a driver whose version, binary and trust are unchanged keeps its host and
   * descriptors; any other host stops, awaited. Answers the descriptors now.
   */
  reload(): Promise<DriverDescriptor[]>;
  /** Stops one driver's host, if it runs (shutdown, exit, then the tree killed), and awaits it. */
  stopDriver(id: string): Promise<void>;
  stop(): Promise<void>;
  /** Kills every running driver now, without waiting: the core is about to exit (review of #493, H2). */
  killAll(): void;
}

/**
 * Records each process `owner` starts with the identity the system gives it after the start, and forgets it at its
 * exit. A process that exits before its identity is read is never recorded.
 */
function recordProcess(
  tracked: TrackedProcesses,
  owner: string,
  identity: (pid: number) => Promise<ProcessIdentity | null>,
): (pid: number, running: boolean) => void {
  const exited = new Set<number>();
  /** A store already closed (the core's close kills drivers, which exit after it): the next start checks the row. */
  const quietly = (write: () => void): void => {
    try {
      write();
    } catch {
      // Nothing to record into any more.
    }
  };
  return (pid, running) => {
    if (!running) {
      exited.add(pid);
      quietly(() => tracked.remove(owner, pid));
      return;
    }
    exited.delete(pid);
    void identity(pid)
      .catch(() => null)
      .then((live) => {
        if (live === null || exited.has(pid)) return;
        quietly(() =>
          tracked.add({
            kind: 'externalDriver',
            owner,
            pid,
            program: live.program,
            startedAt: live.startedAt.toISOString(),
          }),
        );
      });
  };
}

interface Loaded {
  /** What makes the host reusable: the version, the binary's pin and why it is unavailable, if it is. */
  key: string;
  host: DriverHost;
  descriptors: DriverDescriptor[];
}

export function loadExternalDrivers(opts: {
  dataDir: string;
  /** The built-in drivers, whose engines, URL schemes and file extensions no external driver may claim. */
  builtins: readonly DriverDescriptor[];
  logger: Logger;
  /**
   * Where each running driver's pid is recorded with its identity (Step 6, on WP 5.19's table), so a core killed with
   * SIGKILL leaves the row and the next start's killLeftovers kills the driver while it is still that process.
   */
  tracked?: TrackedProcesses;
  /** The pid's identity (`processIdentity`); a test seam. */
  identity?: (pid: number) => Promise<ProcessIdentity | null>;
  /** WP 5.2: which installed versions may run (plugins/trust-check.ts), asked at each discovery. */
  trust?: DiscoveryOptions['trust'];
}): ExternalDrivers {
  const driversDir = path.join(opts.dataDir, 'drivers');
  const { logger } = opts;
  const identity = opts.identity ?? ((pid: number) => processIdentity(pid, process.platform));
  let loaded = new Map<string, Loaded>();

  /** Discovery, keeping each unchanged driver's host; answers the hosts that are no longer used. */
  function scan(): DriverHost[] {
    const found = existsSync(driversDir)
      ? discoverExternalDrivers({
          driversDir,
          platform: currentPlatform(),
          builtins: opts.builtins.map((descriptor) => descriptor.info),
          logger,
          ...(opts.trust ? { trust: opts.trust } : {}),
        })
      : [];
    const next = new Map<string, Loaded>();
    // The registry's own rule, checked here so that only a built-in driver can make it throw at start (review of
    // #493, H1): a driver whose engines would clash with one registered already, or with each other, is skipped whole.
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
      const key = JSON.stringify([manifest.version, launch?.sha256 ?? null, unavailable?.reason ?? null]);
      const before = loaded.get(manifest.id);
      if (before?.key === key) {
        next.set(manifest.id, before);
        continue;
      }
      const host = createDriverHost(
        {
          ...meta,
          displayName: manifest.engines[0]?.info.displayName ?? manifest.name,
          engines: manifest.engines.map((engine) => engine.info.engine),
          launch,
          unavailable,
        },
        {
          logger,
          verify: verifyBinary,
          ...(opts.tracked
            ? { onProcess: recordProcess(opts.tracked, `externalDriver:${manifest.id}`, identity) }
            : {}),
        },
      );
      next.set(manifest.id, {
        key,
        host,
        descriptors: manifest.engines.map((engine) =>
          createExternalDescriptor(engine, host, meta, {
            openRelay: (params) => openRelay(params, { maxSockets: RELAY_SOCKETS_MAX, logger }),
          }),
        ),
      });
      logger.info('Found an external driver', {
        ...meta,
        engines: manifest.engines.map((engine) => engine.info.engine),
        ...(unavailable ? { unavailable: unavailable.reason } : {}),
      });
    }
    const gone = [...loaded]
      .filter(([id, entry]) => next.get(id)?.host !== entry.host)
      .map(([, entry]) => entry.host);
    loaded = next;
    return gone;
  }

  const descriptorsNow = (): DriverDescriptor[] => [...loaded.values()].flatMap((entry) => entry.descriptors);
  scan();
  return {
    get descriptors() {
      return descriptorsNow();
    },
    async reload() {
      await Promise.all(scan().map((host) => host.stop()));
      return descriptorsNow();
    },
    async stopDriver(id) {
      await loaded.get(id)?.host.stop();
    },
    async stop() {
      await Promise.all([...loaded.values()].map((entry) => entry.host.stop()));
    },
    killAll() {
      for (const entry of loaded.values()) entry.host.killAll();
    },
  };
}
