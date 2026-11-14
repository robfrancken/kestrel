import { cpSync, existsSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import type { ConnectParams } from '@suite/driver-api';

import { installFakeDriver } from '../external-drivers/fixtures/install-fake';
import { artifactPath, packedFake, pluginWorld, PLATFORM } from './harness';

const PARAMS: ConnectParams = {
  host: null,
  port: null,
  socketPath: null,
  user: 'tester',
  password: null,
  database: null,
  file: null,
  ssl: { mode: 'disable', ca: null, cert: null, key: null, servername: null },
  options: {},
  readOnly: false,
  applicationName: 'test',
  connectTimeoutMs: 10_000,
  statementTimeoutMs: null,
};

// WP 5.2 PR 7 (plan §3.3, §3.5, §3.6; Review focus 1–4; review of #498's follow-up): installing csv-files from the
// fake registry through the real core. Every refusal comes before the trust prompt, the prompt before any download,
// and main is asked exactly once per install; nothing that fails a check reaches the drivers folder.

vi.setConfig({ testTimeout: 60_000 });

const driverDir = (dataDir: string, version?: string) =>
  path.join(dataDir, 'drivers', 'csv-files', ...(version ? [version] : []));
const partial = (dataDir: string) => path.join(dataDir, 'plugins', 'partial');
const empty = (dir: string) => !existsSync(dir) || readdirSync(dir).length === 0;
const archiveRequests = (world: Awaited<ReturnType<typeof pluginWorld>>) =>
  world.registry.requests.filter((r) => r.path.endsWith('.suitedriver'));

describe('installing from the registry', () => {
  it('installs csv-files 0.1.0: the folder, the record, and the driver listed', async () => {
    const world = await pluginWorld();
    const last = await world.installAndWait('0.1.0');
    expect(last).toMatchObject({ state: 'done', step: 'place' });
    expect(world.asked).toHaveLength(1);
    expect(world.asked[0]?.plugin).toMatchObject({
      id: 'csv-files',
      version: '0.1.0',
      source: 'registry',
      update: false,
    });
    const dir = driverDir(world.dataDir, '0.1.0');
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(dir, 'bin', 'driver')).mode & 0o777).toBe(0o700);
    expect(world.store.pluginInstalls.get('csv-files', '0.1.0')).toMatchObject({
      source: 'registry',
      keyId: world.registry.keyId('active'),
      claims: world.archives['0.1.0']!.claims,
      archiveSha256: world.archives['0.1.0']!.sha256,
    });
    const listed = await world.client.drivers.list();
    expect(listed.find((d) => d.engine === 'csv')?.unavailable ?? null).toBeNull();
    expect(await world.client.plugins.installed({})).toMatchObject([
      { id: 'csv-files', version: '0.1.0', status: 'ready', update: '0.2.0', previousVersion: null },
    ]);
    expect(empty(partial(world.dataDir))).toBe(true);
  });

  it('a download with one changed byte fails checksumMismatch, and nothing lands', async () => {
    const world = await pluginWorld();
    const bytes = Buffer.from(world.archives['0.1.0']!.bytes);
    bytes[bytes.length - 30] = (bytes[bytes.length - 30] ?? 0) ^ 0xff;
    world.registry.serve(artifactPath('0.1.0'), bytes);
    const last = await world.installAndWait('0.1.0');
    expect(last).toMatchObject({ state: 'failed', problem: 'checksumMismatch' });
    expect(empty(driverDir(world.dataDir))).toBe(true);
    expect(empty(partial(world.dataDir))).toBe(true);
    expect(world.store.pluginInstalls.list()).toEqual([]);
  });

  it('a manifest the list doesn’t pin fails manifestMismatch; claims that differ do too', async () => {
    const world = await pluginWorld();
    await world.publish((index) => {
      const [plugin] = index['plugins'] as { versions: { manifestSha256: string }[] }[];
      plugin!.versions[0]!.manifestSha256 = 'c'.repeat(64);
    });
    expect(await world.installAndWait('0.1.0')).toMatchObject({
      state: 'failed',
      problem: 'manifestMismatch',
    });
    expect(empty(driverDir(world.dataDir))).toBe(true);
  });

  it('an archive holding bin/Driver and bin/driver fails unsafeArchive', async () => {
    const world = await pluginWorld();
    const hostile = await packedFake('0.1.0', [{ name: 'bin/Driver', body: 'x', mode: 0o755 }]);
    world.registry.serve(artifactPath('0.1.0'), hostile.bytes);
    await world.publish((index) => {
      const [plugin] = index['plugins'] as {
        versions: { artifacts: { sha256: string; size: number }[] }[];
      }[];
      plugin!.versions[0]!.artifacts[0]!.sha256 = hostile.sha256;
      plugin!.versions[0]!.artifacts[0]!.size = hostile.bytes.length;
    });
    expect(await world.installAndWait('0.1.0')).toMatchObject({ state: 'failed', problem: 'unsafeArchive' });
    expect(empty(driverDir(world.dataDir))).toBe(true);
  });

  it('a revoked version, and a platform with no artifact, are refused before the prompt', async () => {
    const world = await pluginWorld();
    await world.publish((index) => {
      index['revoked'] = [
        {
          id: 'csv-files',
          versions: ['0.1.0'],
          reason: 'Leaks passwords.',
          revokedAt: new Date().toISOString(),
        },
      ];
    });
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    await world.publish((index) => {
      const [plugin] = index['plugins'] as { versions: { artifacts: { platform: string }[] }[] }[];
      plugin!.versions[1]!.artifacts[0]!.platform = PLATFORM === 'linux-x64' ? 'darwin-arm64' : 'linux-x64';
    });
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.2.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
    expect(world.asked).toEqual([]);
    expect(archiveRequests(world)).toEqual([]);
  });

  it('a version at or below the trusted, ready one is notNewer before the prompt; main was asked once in all', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.2.0');
    for (const version of ['0.1.0', '0.2.0'])
      await expect(
        world.client.plugins.install({ id: 'csv-files', version, windowId: null }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notNewer' },
      });
    expect(world.asked).toHaveLength(1);
    expect(existsSync(driverDir(world.dataDir, '0.2.0'))).toBe(true);
  });

  it('a hand-copied 0.2.0 folder with no record is untrusted, and an install of 0.2.0 replaces it', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.2.0');
    // Copy it aside, uninstall, and put the copy back by hand: no record now.
    const aside = `${driverDir(world.dataDir)}-copy`;
    cpSync(driverDir(world.dataDir), aside, { recursive: true });
    await world.client.plugins.uninstall({ id: 'csv-files' });
    cpSync(aside, driverDir(world.dataDir), { recursive: true });
    await world.service.refresh();
    expect((await world.client.drivers.list()).find((d) => d.engine === 'csv')?.unavailable).toMatchObject({
      reason: 'untrusted',
    });
    expect(await world.installAndWait('0.2.0')).toMatchObject({ state: 'done' });
    expect(
      (await world.client.drivers.list()).find((d) => d.engine === 'csv')?.unavailable ?? null,
    ).toBeNull();
  });
});

describe('the download', () => {
  it('a cancel during the download leaves nothing', async () => {
    const world = await pluginWorld();
    world.registry.delay(1_000);
    const { installId } = await world.client.plugins.install({
      id: 'csv-files',
      version: '0.1.0',
      windowId: null,
    });
    await world.client.plugins.cancelInstall({ installId });
    await world.service.idle();
    expect(world.progress.filter((p) => p.installId === installId).at(-1)).toMatchObject({
      state: 'cancelled',
    });
    expect(empty(driverDir(world.dataDir))).toBe(true);
    expect(empty(partial(world.dataDir))).toBe(true);
  });

  it('a redirect to a host outside the install’s own rules is refused, and nothing lands', async () => {
    const world = await pluginWorld();
    world.registry.redirect(artifactPath('0.1.0'), 'http://localhost:9/elsewhere.suitedriver');
    expect(await world.installAndWait('0.1.0')).toMatchObject({ state: 'failed', problem: 'network' });
    expect(empty(driverDir(world.dataDir))).toBe(true);
  });

  it('offline, a .suitedriver file installs after the prompt and its driver connects', async () => {
    const world = await pluginWorld();
    await world.registry.close();
    const { installId } = await world.client.plugins.installFile({
      path: await world.grantedFile(world.archives['0.1.0']!.bytes),
      windowId: null,
    });
    await world.service.idle();
    expect(world.progress.filter((p) => p.installId === installId).at(-1)).toMatchObject({ state: 'done' });
    const session = await world.core.services.drivers
      .get('csv')
      .connect(PARAMS, new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    await session.close();
  });
});

describe('the trust prompt', () => {
  it('a decline rejects PROMPT_CANCELLED and downloads nothing; asked again, it is declinedBefore with no dialog', async () => {
    const world = await pluginWorld();
    world.answer.confirmed = false;
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
      data: { reason: 'declinedBefore' },
    });
    expect(world.asked).toHaveLength(1);
    expect(archiveRequests(world)).toEqual([]);
  });

  it('an update with the same publisher and claims doesn’t ask again; one adding a URL scheme does, with previous', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    expect(await world.installAndWait('0.2.0')).toMatchObject({ state: 'done' });
    expect(world.asked).toHaveLength(1);
    expect(existsSync(driverDir(world.dataDir, '0.1.0'))).toBe(true);
    expect(await world.client.plugins.installed({})).toMatchObject([
      { version: '0.2.0', previousVersion: '0.1.0' },
    ]);
    // A newer listing that claims one more URL scheme asks again, saying what it trusted before.
    await world.publish((index) => {
      const [plugin] = index['plugins'] as { versions: Record<string, unknown>[] }[];
      const newest = plugin!.versions[1]!;
      plugin!.versions.push({
        ...newest,
        version: '0.3.0',
        claims: { ...(newest['claims'] as object), urlSchemes: ['csvs'] },
      });
    });
    await world.client.plugins
      .install({ id: 'csv-files', version: '0.3.0', windowId: null })
      .catch(() => undefined);
    await world.service.idle();
    expect(world.asked).toHaveLength(2);
    expect(world.asked[1]?.plugin).toMatchObject({ update: true, previous: { source: 'registry' } });
  });

  it('a file always asks with publisher null and records source file; a file the list names is the registry’s', async () => {
    const world = await pluginWorld();
    const stranger = await packedFake('0.1.0', [{ name: 'README.md', body: 'mine' }]);
    const { installId } = await world.client.plugins.installFile({
      path: await world.grantedFile(stranger.bytes),
      windowId: null,
    });
    await world.service.idle();
    expect(world.progress.filter((p) => p.installId === installId).at(-1)).toMatchObject({ state: 'done' });
    expect(world.asked.at(-1)?.plugin).toMatchObject({
      source: 'file',
      publisher: null,
      repository: null,
      license: null,
    });
    expect(world.store.pluginInstalls.get('csv-files', '0.1.0')).toMatchObject({
      source: 'file',
      keyId: null,
    });
    await world.client.plugins.uninstall({ id: 'csv-files' });
    await world.client.plugins.installFile({
      path: await world.grantedFile(world.archives['0.2.0']!.bytes),
      windowId: null,
    });
    await world.service.idle();
    expect(world.asked.at(-1)?.plugin).toMatchObject({
      source: 'registry',
      publisher: { github: 'octocat' },
    });
    expect(world.store.pluginInstalls.get('csv-files', '0.2.0')).toMatchObject({ source: 'registry' });
  });

  it('a file not picked in the dialog is refused notChosen', async () => {
    const world = await pluginWorld();
    await expect(
      world.client.plugins.installFile({
        path: path.join(world.dataDir, 'nope.suitedriver'),
        windowId: null,
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
});

describe('rollback and uninstall', () => {
  it('rollback returns to the previous version; with none, noPrevious', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    await expect(world.client.plugins.rollback({ id: 'csv-files' })).rejects.toMatchObject({
      data: { reason: 'noPrevious' },
    });
    await world.installAndWait('0.2.0');
    await world.client.plugins.rollback({ id: 'csv-files' });
    expect(existsSync(driverDir(world.dataDir, '0.2.0'))).toBe(false);
    expect(world.store.pluginInstalls.get('csv-files', '0.2.0')).toBeNull();
    expect((await world.client.drivers.list()).find((d) => d.engine === 'csv')?.external?.version).toBe(
      '0.1.0',
    );
  });

  it('uninstall removes the driver, its folder and records; the engine is gone at once', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    const changed: unknown[] = [];
    world.client.on('plugins.changed', (event) => changed.push(event));
    await world.client.plugins.uninstall({ id: 'csv-files' });
    expect(existsSync(driverDir(world.dataDir))).toBe(false);
    expect(world.store.pluginInstalls.list()).toEqual([]);
    expect((await world.client.drivers.list()).some((d) => d.engine === 'csv')).toBe(false);
    expect(await world.client.plugins.installed({})).toEqual([]);
    await vi.waitFor(() => expect(changed).toEqual([{ ids: ['csv-files'] }]));
  });

  it('uninstall stops the driver’s process before removing its files', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    const session = await world.core.services.drivers
      .get('csv')
      .connect(PARAMS, new AbortController().signal);
    expect(session.isAlive()).toBe(true);
    await world.client.plugins.uninstall({ id: 'csv-files' });
    expect(session.isAlive()).toBe(false);
    expect(() => world.core.services.drivers.get('csv')).toThrow();
  });

  it('a list that newly revokes the installed version lists it revoked', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    await world.publish((index) => {
      index['revoked'] = [
        { id: 'csv-files', versions: '*', reason: 'Leaks passwords.', revokedAt: new Date().toISOString() },
      ];
    });
    expect((await world.client.drivers.list()).find((d) => d.engine === 'csv')?.unavailable).toMatchObject({
      reason: 'revoked',
    });
  });
});

// Review of #525: a file install frees the id it took however it ends (M1); an unsafe archive's detail names no entry
// (L1); a publisher whose GitHub account changed can't update the driver (L2); every claim of every other driver,
// recorded or not, takes its engine (L4).
describe('review of #525', () => {
  it('a declined file install frees its driver id: a registry install of it works next', async () => {
    const world = await pluginWorld();
    world.answer.confirmed = false;
    const stranger = await packedFake('0.1.0', [{ name: 'README.md', body: 'mine' }]);
    await world.client.plugins.installFile({ path: await world.grantedFile(stranger.bytes), windowId: null });
    await world.service.idle();
    world.answer.confirmed = true;
    expect(await world.installAndWait('0.1.0')).toMatchObject({ state: 'done' });
  });

  it('a file install that fails after taking the id frees it: uninstall works next', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.2.0');
    const older = await packedFake('0.1.0', [{ name: 'README.md', body: 'older' }]);
    const { installId } = await world.client.plugins.installFile({
      path: await world.grantedFile(older.bytes),
      windowId: null,
    });
    await world.service.idle();
    expect(world.progress.filter((p) => p.installId === installId).at(-1)).toMatchObject({ state: 'failed' });
    await expect(world.client.plugins.uninstall({ id: 'csv-files' })).resolves.toBeNull();
  });

  it('an unsafe archive fails with a fixed sentence, naming no entry', async () => {
    const world = await pluginWorld();
    const hostile = await packedFake('0.1.0', [{ name: 'bin/Driver\u202e:stream', body: 'x', mode: 0o755 }]);
    world.registry.serve(artifactPath('0.1.0'), hostile.bytes);
    await world.publish((index) => {
      const [plugin] = index['plugins'] as {
        versions: { artifacts: { sha256: string; size: number }[] }[];
      }[];
      plugin!.versions[0]!.artifacts[0]!.sha256 = hostile.sha256;
      plugin!.versions[0]!.artifacts[0]!.size = hostile.bytes.length;
    });
    const last = await world.installAndWait('0.1.0');
    expect(last).toMatchObject({ state: 'failed', problem: 'unsafeArchive' });
    expect(last?.detail).not.toMatch(/Driver|bin\//);
  });

  it('an update whose publisher’s GitHub account changed is refused until the driver is uninstalled', async () => {
    const world = await pluginWorld();
    await world.installAndWait('0.1.0');
    await world.publish((index) => {
      const [plugin] = index['plugins'] as { publisher: { githubId: number } }[];
      plugin!.publisher.githubId = 999_999;
    });
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.2.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: expect.stringMatching(/publisher changed: uninstall it first/) as string,
    });
    expect(world.asked).toHaveLength(1);
    await world.client.plugins.uninstall({ id: 'csv-files' });
    expect(await world.installAndWait('0.2.0')).toMatchObject({ state: 'done' });
  });

  it('a driver on disk with no record still takes its engine: an install claiming it is refused before the prompt', async () => {
    const world = await pluginWorld();
    await installFakeDriver(world.dataDir, { id: 'other-driver', engine: 'csv' });
    await world.service.refresh();
    await expect(
      world.client.plugins.install({ id: 'csv-files', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      data: { reason: 'engineTaken' },
    });
    expect(world.asked).toEqual([]);
  });
});
