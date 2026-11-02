import type { ChildProcess } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createStreamTransport, DriverManifestSchema } from '@suite/driver-api/protocol';
import { runConformanceSuite } from '@suite/driver-api/conformance';
import { afterAll, afterEach, describe, expect, it } from 'vitest';

import { createProtocolClient, type ProtocolClient } from '../../packages/core/src/external-drivers/client';
import { currentPlatform, discoverExternalDrivers } from '../../packages/core/src/external-drivers/discovery';
import { driverEnvironment } from '../../packages/core/src/external-drivers/env';
import { loadExternalDrivers } from '../../packages/core/src/external-drivers/index';
import type { LaunchSpec } from '../../packages/core/src/external-drivers/launch';
import { killPidTreeNow, spawnInGroup } from '../../packages/core/src/jobs/process-tree';
import { loadBuiltinDrivers } from '../../packages/core/src/server/drivers';
import type { Logger } from '../../packages/core/src/services';
import { CONFORMANCE_FILE, ConformanceFileSchema, prepareConformance, type ConformanceFile } from './fixture';

// `pnpm driver:conformance <path>` (WP 5.1 PR 7, plan §3.8): the driver conformance suite against an external
// driver's folder, through the real host. The folder is copied into a drivers folder of its own, so the core's
// discovery reads it with every check it makes in the app (ownership, the manifest, the binary's hash, the claims);
// the core's loadExternalDrivers then starts it with the real host, the adapter and the relay. Before the suite, the
// runner's own checks: the handshake, the exit when stdin closes, and the stop on `shutdown`. A driver reaches the
// network only through the relay, and only the hosts its params name.

const folder = process.env['SUITE_DRIVER_PATH'];
const EXIT_MS = 2_000;

/** Warnings and errors, so a skipped or broken driver says why; the rest is the app's log, not the run's. */
const logger: Logger = {
  error: (message, fields) => console.error(message, fields ?? ''),
  warn: (message, fields) => console.error(message, fields ?? ''),
  info: () => undefined,
  debug: () => undefined,
};

/** The file beside the manifest, checked; at most 1 MiB. */
function readConformanceFile(dir: string): ConformanceFile {
  const file = path.join(dir, CONFORMANCE_FILE);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 1024 * 1024)
    throw new Error(`${CONFORMANCE_FILE} is missing from ${dir}, isn't a regular file, or is over 1 MiB`);
  const parsed = ConformanceFileSchema.safeParse(JSON.parse(readFileSync(file, 'utf8')));
  if (!parsed.success)
    throw new Error(
      `${CONFORMANCE_FILE} isn't valid:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  return parsed.data;
}

/** A drivers folder holding a copy of `dir` at <id>/<version>, owned by this user and writable by no one else. */
function stage(dir: string): { dataDir: string; manifest: ReturnType<typeof DriverManifestSchema.parse> } {
  const manifest = DriverManifestSchema.parse(
    JSON.parse(readFileSync(path.join(dir, 'suite-driver.json'), 'utf8')),
  );
  const dataDir = mkdtempSync(path.join(tmpdir(), 'suite-driver-conformance-'));
  const target = path.join(dataDir, 'drivers', manifest.id, manifest.version);
  mkdirSync(target, { recursive: true });
  cpSync(dir, target, { recursive: true });
  const tighten = (at: string): void => {
    chmodSync(at, 0o755);
    for (const entry of readdirSync(at, { withFileTypes: true }))
      if (entry.isDirectory()) tighten(path.join(at, entry.name));
      else if (entry.isFile()) {
        const file = path.join(at, entry.name);
        chmodSync(file, lstatSync(file).mode & 0o755);
      }
  };
  tighten(dataDir);
  return { dataDir, manifest };
}

if (!folder) {
  describe.skip('driver conformance (run it with pnpm driver:conformance <path>)', () => {
    it('needs SUITE_DRIVER_PATH', () => undefined);
  });
} else {
  const file = readConformanceFile(folder);
  const { dataDir, manifest } = stage(folder);
  const builtins = loadBuiltinDrivers();
  const engine = process.env['SUITE_DRIVER_ENGINE'] ?? file.engine ?? manifest.engines[0]?.info.engine ?? '';
  const [discovered] = discoverExternalDrivers({
    driversDir: path.join(dataDir, 'drivers'),
    platform: currentPlatform(),
    builtins: builtins.map((descriptor) => descriptor.info),
    logger,
  });
  const external = loadExternalDrivers({ dataDir, builtins, logger });
  const descriptor = external.descriptors.find((d) => d.info.engine === engine);
  if (!discovered || !descriptor)
    throw new Error(
      `The driver in ${folder} wasn't loaded for engine "${engine}" (engines: ${manifest.engines.map((e) => e.info.engine).join(', ')}); the warnings above say why`,
    );
  if (!discovered.launch || descriptor.info.unavailable)
    throw new Error(
      `The driver can't start here: ${descriptor.info.unavailable?.message ?? 'no binary for this platform'}`,
    );
  const launch: LaunchSpec = discovered.launch;
  const prepared = prepareConformance(file, descriptor, {
    host: process.env['SUITE_DRIVER_HOST'] ?? null,
    port: process.env['SUITE_DRIVER_PORT'] ?? null,
    user: process.env['SUITE_DRIVER_USER'] ?? null,
    password: process.env['SUITE_DRIVER_PASSWORD'] ?? null,
  });
  afterAll(async () => {
    await external.stop();
    prepared.dispose();
    rmSync(dataDir, { recursive: true, force: true });
  });

  describe(`the runner’s own checks: ${manifest.id} ${manifest.version}`, () => {
    const started: ChildProcess[] = [];
    afterEach(() => {
      for (const child of started.splice(0))
        if (child.pid !== undefined && child.exitCode === null) killPidTreeNow(child.pid);
    });

    /** The driver started as the host starts it, with its handshake done. */
    async function start(): Promise<{
      child: ChildProcess;
      client: ProtocolClient;
      exited: Promise<boolean>;
      handshake: Awaited<ReturnType<ProtocolClient['initialize']>>;
    }> {
      const child = spawnInGroup(launch.command, launch.args, {
        cwd: launch.cwd,
        env: driverEnvironment(),
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: false,
      });
      started.push(child);
      child.stderr?.resume();
      const exited = new Promise<boolean>((resolve) => child.on('close', () => resolve(true)));
      if (!child.stdout || !child.stdin) throw new Error('The driver started without stdio');
      const client = createProtocolClient(createStreamTransport(child.stdout, child.stdin), {
        redact: (text) => text,
        onViolation: (reason) => console.error(`protocol violation: ${reason}`),
      });
      const handshake = await client.initialize([engine]);
      return { child, client, exited, handshake };
    }

    const within = (exited: Promise<boolean>, ms: number): Promise<boolean> =>
      Promise.race([exited, new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))]);

    it('does the handshake, naming itself and serving the engine', async () => {
      // initialize checks the protocol version and the engines against the manifest, and rejects otherwise.
      const { handshake } = await start();
      expect(handshake.protocol).toBe(manifest.protocol);
      expect(handshake.driver.name.trim()).not.toBe('');
      expect(handshake.engines.map((e) => e.id)).toContain(engine);
    });

    it(`exits within ${EXIT_MS / 1000} s when stdin closes`, async () => {
      const { child, exited } = await start();
      child.stdin?.end();
      expect(await within(exited, EXIT_MS)).toBe(true);
    });

    it('stops on shutdown', async () => {
      const { client, exited } = await start();
      await client.request('shutdown', {}, { timeoutMs: EXIT_MS });
      client.notify('exit', {});
      expect(await within(exited, EXIT_MS)).toBe(true);
    });
  });

  runConformanceSuite(prepared.fixture, prepared.options);
}
