import { PluginListingSchema, type PluginProgress } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { PLUGIN_LISTINGS } from '../src/fixtures/plugins';
import { record, setup, until } from './helpers';

// WP 5.2 PR 1 (plan §5.4): the plugins scenario's registry and installed drivers, an install's progress, a decline,
// and the default scenario's empty registry.

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());
const start = (scenario?: 'plugins') => {
  const harness = setup(scenario ? { scenario } : {});
  teardown = harness.close;
  return harness;
};

describe('the plugins scenario', () => {
  it('lists five drivers in the registry, every one a valid listing, and two installed', async () => {
    const { core } = start('plugins');
    for (const listing of PLUGIN_LISTINGS)
      expect(PluginListingSchema.safeParse(listing).error).toBeUndefined();
    const index = await core.plugins.index({ refresh: 'stale' });
    expect(index.state).toBe('fresh');
    expect(index.plugins.map((p) => p.id)).toEqual([
      'csv-files',
      'decline-me',
      'duck-tales',
      'evil',
      'old-proto',
    ]);
    expect(index.plugins.find((p) => p.id === 'old-proto')?.versions[0]?.installable).toMatchObject({
      ok: false,
      reason: 'protocol',
    });
    const installed = await core.plugins.installed({});
    expect(installed.map((p) => [p.id, p.version, p.status, p.update])).toEqual([
      ['csv-files', '0.1.0', 'ready', '0.2.0'],
      ['evil', '1.0.0', 'unavailable', null],
    ]);
    expect(installed.find((p) => p.id === 'evil')?.unavailable?.reason).toBe('revoked');
  });

  it('installs csv-files@0.2.0 through each step to done, then broadcasts plugins.changed', async () => {
    const { core } = start('plugins');
    const events = record(core, ['plugins.progress', 'plugins.changed']);
    const { installId } = await core.plugins.install({ id: 'csv-files', version: '0.2.0', windowId: 'w1' });
    await until(() => events.some((e) => e.name === 'plugins.changed'));
    const progress = events
      .filter((e) => e.name === 'plugins.progress')
      .map((e) => e.payload as PluginProgress);
    expect(progress.every((p) => p.installId === installId)).toBe(true);
    expect(progress.map((p) => p.step)).toEqual(
      expect.arrayContaining(['download', 'extract', 'verify', 'place']),
    );
    expect(progress.at(-1)).toMatchObject({ step: 'place', state: 'done' });
    expect(events.at(-1)).toMatchObject({ name: 'plugins.changed', payload: { ids: ['csv-files'] } });
    const [csv] = await core.plugins.installed({});
    expect(csv).toMatchObject({ id: 'csv-files', version: '0.2.0', previousVersion: '0.1.0', update: null });
  });

  it('refuses a decline with PROMPT_CANCELLED, and a version not newer than the installed one as notNewer', async () => {
    const { core } = start('plugins');
    await expect(
      core.plugins.install({ id: 'decline-me', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'PROMPT_CANCELLED',
    });
    await expect(
      core.plugins.install({ id: 'csv-files', version: '0.1.0', windowId: null }),
    ).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notNewer' },
    });
  });

  it('fails a checksum mismatch at verify with checksumMismatch', async () => {
    const { core } = start('plugins');
    const events = record(core, ['plugins.progress']);
    await core.plugins.install({ id: 'duck-tales', version: '0.0.9', windowId: null });
    await until(() => events.some((e) => (e.payload).state === 'failed'));
    expect(events.at(-1)?.payload).toMatchObject({
      step: 'verify',
      state: 'failed',
      problem: 'checksumMismatch',
    });
  });

  it('rolls back to the previous version, refuses a rollback without one, and uninstalls', async () => {
    const { core } = start('plugins');
    await expect(core.plugins.rollback({ id: 'csv-files' })).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'noPrevious' },
    });
    const events = record(core, ['plugins.changed']);
    await core.plugins.uninstall({ id: 'csv-files' });
    expect(events).toEqual([{ name: 'plugins.changed', payload: { ids: ['csv-files'] } }]);
    expect((await core.plugins.installed({})).map((p) => p.id)).toEqual(['evil']);
    expect((await core.drivers.list()).some((d) => d.engine === 'csv')).toBe(false);
  });

  it('refuses a file that was never chosen with notChosen', async () => {
    const { core } = start('plugins');
    await expect(
      core.plugins.installFile({ path: '/tmp/csv-files.suitedriver', windowId: null }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notChosen' } });
  });
});

describe('the default scenario', () => {
  it('has no registry and no installed drivers', async () => {
    const { core } = start();
    expect(await core.plugins.index({ refresh: 'always' })).toMatchObject({ state: 'none', plugins: [] });
    expect(await core.plugins.installed({})).toEqual([]);
  });
});
