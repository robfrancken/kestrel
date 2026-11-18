import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import type { CellValue } from '@suite/contracts';
import type { ConnectParams, DriverDescriptor, DriverSession } from '@suite/driver-api';
import { createStreamTransport, type DriverManifest } from '@suite/driver-api/protocol';
import { afterEach } from 'vitest';

import { createExternalDescriptor } from '#core/external-drivers/adapter/descriptor';
import { currentPlatform, discoverExternalDrivers } from '#core/external-drivers/discovery';
import { createDriverHost, type DriverHost, type HostDeps } from '#core/external-drivers/host';
import { verifyBinary } from '#core/external-drivers/launch';
import { spawnInGroup } from '#core/jobs/process-tree';
import { recordingLogger } from './fixtures';
import { installFakeDriver, type InstallFakeOptions } from './fixtures/install-fake';
import { SCRIPTED_MANIFEST, serveScripted, type ScriptedServer } from './scripted';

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

/**
 * A driver process that isn't one: the scripted driver behind a child's pipes, for the host's own bookkeeping (the
 * crash back-off, each process's idle count) without a real start-up's time in the way (dev run 2026-11-14, where
 * those tests ran past their limit under load). Its pid is past every system's range, so a group kill finds nothing.
 */
export interface ScriptedChild {
  child: ChildProcess;
  driver: ScriptedServer;
  /** Ends it as a SIGKILL does: its pipes close, then `close` with the signal. */
  crash(): void;
}

let fakePid = 2_000_000_000;

function scriptedChild(): ScriptedChild {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const child = Object.assign(new EventEmitter(), {
    stdin,
    stdout,
    stderr,
    pid: fakePid++,
    kill: () => true,
  });
  const driver = serveScripted(createStreamTransport(stdin, stdout), SCRIPTED_MANIFEST);
  let exited = false;
  const exit = (code: number | null, signal: NodeJS.Signals | null): void => {
    if (exited) return;
    exited = true;
    stdout.end();
    stderr.end();
    child.emit('close', code, signal);
  };
  // stdin's end is a driver's cue to exit cleanly, as the fake driver does.
  stdin.on('finish', () => exit(0, null));
  return { child: child as unknown as ChildProcess, driver, crash: () => exit(null, 'SIGKILL') };
}

export interface HostedScripted {
  host: DriverHost;
  descriptor: DriverDescriptor;
  /** Every child the host spawned, in order. */
  children: ScriptedChild[];
}

/** A real host whose processes are scripted children; `setup` scripts each one as it spawns. */
export function hostedScripted(
  deps: Partial<HostDeps> = {},
  setup: (child: ScriptedChild) => void = () => undefined,
): HostedScripted {
  const children: ScriptedChild[] = [];
  const engine = SCRIPTED_MANIFEST.engines[0]!;
  const ids = { driverId: SCRIPTED_MANIFEST.id, version: SCRIPTED_MANIFEST.version };
  const host = createDriverHost(
    {
      ...ids,
      displayName: 'Scripted',
      engines: SCRIPTED_MANIFEST.engines.map((each) => each.info.engine),
      launch: { command: 'scripted', args: [], cwd: tmpdir(), sha256: '0'.repeat(64), label: 'bin/driver' },
      unavailable: null,
    },
    {
      logger: recordingLogger(),
      verify: () => Promise.resolve(),
      ...deps,
      spawn: () => {
        const spawned = scriptedChild();
        children.push(spawned);
        setup(spawned);
        return spawned.child;
      },
    },
  );
  cleanups.push(() => host.stop());
  const descriptor = createExternalDescriptor(engine, host, ids, { openRelay: () => Promise.resolve(null) });
  return { host, descriptor, children };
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

export async function connect(
  hosted: Pick<Hosted, 'descriptor'>,
  extra: Partial<ConnectParams> = {},
): Promise<DriverSession> {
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
