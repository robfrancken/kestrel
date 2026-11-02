import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { MainMethods, PluginProgress } from '@suite/contracts';
import {
  createCoreClient,
  createMainClient,
  createMainServer,
  createMemoryPair,
  type CoreClient,
} from '@suite/rpc';
import { afterEach } from 'vitest';

import { pathGrantsOf } from '#core/files';
import { createMemoryStore, silentLogger, startCore, type CoreHandle } from '#core/index';
import { claimsOf } from '#core/plugins/claims';
import { pluginServiceOf, type PluginService } from '#core/plugins';
import type { AppStore } from '#core/store/types';
import { installFakeDriver } from '../external-drivers/fixtures/install-fake';
import { zipOf } from '../runtimes/managed/fixtures';
import { sampleIndex, startFakeRegistry, type FakeRegistry } from './fixtures/fake-registry';

// WP 5.2 PR 7: a core with a fake registry listing csv-files 0.1.0 and 0.2.0, whose archives are the fake driver packed
// for this platform with their real SHA-256s, and a main that answers the trust prompt as the test says and records
// every time it was asked.

export const PLATFORM = `${process.platform}-${process.arch}`;
export const VERSIONS = ['0.1.0', '0.2.0'] as const;

type ConfirmParams = MainMethods['main.confirmPlugin']['params'];

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const temp = (prefix: string): string => {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

export interface Archive {
  version: string;
  bytes: Buffer;
  sha256: string;
  manifestSha256: string;
  claims: ReturnType<typeof claimsOf>;
}

/** The fake driver for `version`, packed as a .suitedriver: its manifest and binary at the root. */
export async function packedFake(
  version: string,
  entries: { name: string; body: string | Buffer; mode?: number }[] = [],
): Promise<Archive> {
  const stage = temp('suite-pack-stage-');
  const { dir, manifest } = await installFakeDriver(stage, { id: 'csv-files', engine: 'csv', version });
  const manifestBytes = readFileSync(path.join(dir, 'suite-driver.json'));
  const bytes = await zipOf([
    { name: 'suite-driver.json', body: manifestBytes, mode: 0o644 },
    { name: 'bin/driver', body: readFileSync(path.join(dir, 'bin', 'driver')), mode: 0o755 },
    ...entries,
  ]);
  return {
    version,
    bytes,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    manifestSha256: createHash('sha256').update(manifestBytes).digest('hex'),
    claims: claimsOf(manifest),
  };
}

export const artifactPath = (version: string) =>
  `/octocat/suite-driver-csv/releases/download/v${version}/csv-files-${version}-${PLATFORM}.suitedriver`;

export interface PluginWorld {
  registry: FakeRegistry;
  core: CoreHandle;
  client: CoreClient;
  store: AppStore;
  dataDir: string;
  archives: Record<string, Archive>;
  /** Every trust prompt main was asked for. */
  asked: ConfirmParams[];
  /** What main answers next. */
  answer: { confirmed: boolean };
  progress: PluginProgress[];
  service: PluginService;
  /** Publishes the list again, changed by `patch`, and fetches it. */
  publish(patch?: (index: Record<string, unknown>) => void): Promise<void>;
  /** Installs and waits for the install to end; answers its last progress. */
  installAndWait(version: string): Promise<PluginProgress | undefined>;
  /** A .suitedriver file on disk, granted as `plugin`. */
  grantedFile(bytes: Buffer): Promise<string>;
}

export async function pluginWorld(): Promise<PluginWorld> {
  const registry = await startFakeRegistry();
  cleanups.push(() => registry.close());
  const root = temp('suite-plugins-');
  const dataDir = path.join(root, 'data');
  const archives: Record<string, Archive> = {};
  for (const version of VERSIONS) {
    archives[version] = await packedFake(version);
    registry.serve(artifactPath(version), archives[version].bytes);
  }
  const store = createMemoryStore();
  store.settings.set('plugins.registryUrl', registry.url);
  const asked: ConfirmParams[] = [];
  const answer = { confirmed: true };
  const [mainClient, mainServer] = createMemoryPair();
  createMainServer({
    handlers: {
      'main.secrets.status': () => ({ available: true, backend: 'keychain', weak: false }),
      'main.confirmPlugin': (params) => {
        asked.push(params);
        return { confirmed: answer.confirmed };
      },
    },
  }).connect(mainServer);
  const core = startCore({
    parentPort: null,
    paths: { dataDir, tempDir: path.join(root, 'tmp'), logsDir: path.join(root, 'logs') },
    store,
    logger: silentLogger,
    validateResults: true,
    drivers: [],
    main: createMainClient(mainClient),
    plugins: { registryKeys: registry.keys(), artifactOrigin: registry.origin },
  });
  cleanups.push(() => core.close());
  const [transport, server] = createMemoryPair();
  core.connect(server);
  const client = createCoreClient(transport, { windowId: 'w1', validateResults: true });
  const progress: PluginProgress[] = [];
  client.on('plugins.progress', (event) => progress.push(event));
  const service = pluginServiceOf(core.services)!;
  let sequence = 42;
  const publish = async (patch?: (index: Record<string, unknown>) => void) => {
    const index = sampleIndex(registry.origin, { sequence: sequence++, now: new Date() });
    const [plugin] = index['plugins'] as { versions: Record<string, unknown>[] }[];
    plugin!.versions = VERSIONS.map((version) => ({
      ...plugin!.versions.find((v) => v['version'] === version),
      manifestSha256: archives[version]!.manifestSha256,
      claims: archives[version]!.claims,
      artifacts: [
        {
          platform: PLATFORM,
          url: `${registry.origin}${artifactPath(version)}`,
          sha256: archives[version]!.sha256,
          size: archives[version]!.bytes.length,
        },
      ],
    }));
    patch?.(index);
    registry.publish(index);
    await client.plugins.index({ refresh: 'always' });
  };
  await publish();
  return {
    registry,
    core,
    client,
    store,
    dataDir,
    archives,
    asked,
    answer,
    progress,
    service,
    publish,
    async installAndWait(version) {
      const { installId } = await client.plugins.install({ id: 'csv-files', version, windowId: 'w1' });
      await service.idle();
      return progress.filter((p) => p.installId === installId).at(-1);
    },
    async grantedFile(bytes) {
      const file = path.join(root, `picked-${Math.random().toString(36).slice(2)}.suitedriver`);
      writeFileSync(file, bytes);
      await pathGrantsOf(core.services).grant('plugin', [file]);
      return file;
    },
  };
}
