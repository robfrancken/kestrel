import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { CellValue } from '@suite/contracts';
import type { ConnectParams, DriverDescriptor, DriverSession } from '@suite/driver-api';
import type { DriverManifest } from '@suite/driver-api/protocol';
import { afterEach } from 'vitest';

import { createExternalDescriptor } from '#core/external-drivers/adapter/descriptor';
import { currentPlatform, discoverExternalDrivers } from '#core/external-drivers/discovery';
import { createDriverHost, type DriverHost, type HostDeps } from '#core/external-drivers/host';
import { verifyBinary } from '#core/external-drivers/launch';
import { spawnInGroup } from '#core/jobs/process-tree';
import { recordingLogger } from './fixtures';
import { installFakeDriver, type InstallFakeOptions } from './fixtures/install-fake';

// The fake driver as a real process behind a real host (WP 5.1 PR 6): installed in a temporary data folder, found by
// discovery, and wrapped in the adapter's descriptor, as the core registers it. Every host started here is stopped
// after each test, and its folder removed.

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export interface Hosted {
  host: DriverHost;
  descriptor: DriverDescriptor;
  manifest: DriverManifest;
  binary: string;
  logger: ReturnType<typeof recordingLogger>;
  /** How many times the host spawned. */
  spawns(): number;
}

export async function hostedFake(
  install: InstallFakeOptions = {},
  deps: Partial<HostDeps> = {},
): Promise<Hosted> {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-host-'));
  cleanups.push(() => rmSync(dataDir, { recursive: true, force: true }));
  const { manifest, binary } = await installFakeDriver(dataDir, install);
  const logger = recordingLogger();
  const [found] = discoverExternalDrivers({
    driversDir: path.join(dataDir, 'drivers'),
    platform: currentPlatform(),
    builtins: [],
    logger,
  });
  if (!found) throw new Error(`Discovery skipped the fake: ${JSON.stringify(logger.lines)}`);
  let spawns = 0;
  const host = createDriverHost(
    {
      driverId: manifest.id,
      version: manifest.version,
      displayName: 'Fake',
      engines: manifest.engines.map((engine) => engine.info.engine),
      launch: found.launch,
      unavailable: found.unavailable,
    },
    {
      logger,
      verify: verifyBinary,
      ...deps,
      spawn: (command, args, options) => {
        spawns++;
        return (deps.spawn ?? spawnInGroup)(command, args, options);
      },
    },
  );
  cleanups.push(() => host.stop());
  const descriptor = createExternalDescriptor(
    manifest.engines[0]!,
    host,
    { driverId: manifest.id, version: manifest.version },
    { openRelay: () => Promise.resolve(null) },
  );
  return { host, descriptor, manifest, binary, logger, spawns: () => spawns };
}

export const params = (extra: Partial<ConnectParams> = {}): ConnectParams => ({
  host: null,
  port: null,
  socketPath: null,
  user: 'tester',
  password: 'pw-for-tests',
  database: 'postgres',
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'HostTest',
  connectTimeoutMs: 5000,
  statementTimeoutMs: null,
  ...extra,
});

export async function connect(hosted: Hosted, extra: Partial<ConnectParams> = {}): Promise<DriverSession> {
  const session = await hosted.descriptor.connect(params(extra), new AbortController().signal);
  cleanups.push(() => session.close().catch(() => undefined));
  return session;
}

/** Runs `sql` and answers its rows. */
export async function run(
  session: DriverSession,
  sql: string,
  opts: { onRows?: (rows: CellValue[][]) => Promise<void>; batchSize?: number } = {},
): Promise<CellValue[][]> {
  const rows: CellValue[][] = [];
  await session.execute(sql, {
    signal: new AbortController().signal,
    batchSize: opts.batchSize ?? 100,
    onColumns: () => undefined,
    onRows: async (batch) => {
      rows.push(...batch);
      await opts.onRows?.(batch);
    },
  });
  return rows;
}

/** Whether a pid is a live process. */
export const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

export async function until(check: () => boolean, timeoutMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for a condition');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}
