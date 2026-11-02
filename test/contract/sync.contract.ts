import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createMockCore, MOCK_SYNC_PASSPHRASE } from '@suite/mock-core';
import type { CoreClient } from '@suite/rpc';
import { expect, onTestFinished } from 'vitest';

import { contract, type ContractContext } from './_harness';

// sync.* (WP 5.20, 2.47.0, 02 §5.ax): the target, scopes and secrets mode, the write-only passphrase, a run and the
// review list. Owner: WP 5.20. The folder cases run on the core since PR 6; the review-list cases need a folder another
// computer filled, which the core's own sync tests build (test/sync), so they stay on the mock.

const PASSPHRASE = 'a passphrase of the test';

/** A fresh folder, removed when the case ends. */
function folder(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'suite-sync-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/**
 * A window on a target whose sync folder holds a conflict, an `endpointWithSecret` hold and a `runsCode` hold sent
 * from another computer, sealed with MOCK_SYNC_PASSPHRASE: on the mock, its `sync` scenario. WP 5.20 PR 6 builds the
 * same on the core from two computers' folders.
 */
function withHolds({ target }: ContractContext): CoreClient {
  if (target !== 'mock') throw new Error('The review-list cases run on the mock: the core’s own sync tests cover it');
  const mock = createMockCore({ scenario: 'sync', validateResults: true });
  onTestFinished(() => mock.close());
  return mock.createClient({ windowId: 'contract', validateResults: true });
}

const on = async (core: CoreClient, chooseFiles: ContractContext['chooseFiles']): Promise<string> => {
  const dir = folder();
  await chooseFiles([dir], 'sync');
  await core.sync.configure({
    target: { kind: 'folder', path: dir },
    scopes: ['settings'],
    secrets: 'encrypt',
  });
  return dir;
};

contract('sync', ({ test }) => {
  test(
    'status never carries the passphrase',
    async ({ core, chooseFiles }) => {
      expect(await core.sync.status()).toMatchObject({ state: 'off', target: null, hasPassphrase: false });
      await on(core, chooseFiles);
      await core.sync.setPassphrase({ passphrase: PASSPHRASE });
      const status = await core.sync.status();
      expect(status).toMatchObject({ state: 'idle', secrets: 'encrypt', hasPassphrase: true });
      expect(JSON.stringify(status)).not.toContain(PASSPHRASE);
      expect(JSON.stringify(await core.sync.items())).not.toContain(PASSPHRASE);
    },
  );

  test(
    'configure needs a folder chosen with grant sync',
    async ({ core, target, chooseFiles }) => {
      const dir = folder();
      const configure = () =>
        core.sync.configure({
          target: { kind: 'folder', path: dir },
          scopes: ['connections'],
          secrets: 'exclude',
        });
      await expect(
        core.sync.configure({
          target: { kind: 'folder', path: 'sync' },
          scopes: ['connections'],
          secrets: 'exclude',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
      // The mock has no directory dialog: every absolute folder counts as chosen there.
      if (target === 'core')
        await expect(configure()).rejects.toMatchObject({
          code: 'INVALID_INPUT',
          data: { reason: 'notChosen' },
        });
      await chooseFiles([dir], 'sync');
      expect(await configure()).toMatchObject({ state: 'idle', target: { kind: 'folder', path: dir } });
    },
  );

  test(
    'setPassphrase refuses a wrong passphrase and changes nothing',
    async (ctx) => {
      const core = withHolds(ctx);
      await core.sync.setPassphrase({ passphrase: null });
      const before = await core.sync.status();
      expect(before).toMatchObject({ state: 'needsPassphrase', hasPassphrase: false });
      await expect(
        core.sync.setPassphrase({ passphrase: 'not the folder passphrase' }),
      ).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'wrongPassphrase' },
      });
      expect(await core.sync.status()).toEqual(before);
      // replace without the current one here first.
      await expect(core.sync.setPassphrase({ passphrase: PASSPHRASE, replace: true })).rejects.toMatchObject({
        data: { reason: 'passphraseUnknown' },
      });
      await core.sync.setPassphrase({ passphrase: MOCK_SYNC_PASSPHRASE });
      expect(await core.sync.status()).toMatchObject({ state: 'idle', hasPassphrase: true });
    },
    { mockOnly: '5.20' },
  );

  test(
    "a new target forgets the old folder's verifier",
    async (ctx) => {
      const core = withHolds(ctx);
      const dir = folder();
      await ctx.chooseFiles([dir], 'sync');
      await core.sync.configure({
        target: { kind: 'folder', path: dir },
        scopes: ['settings'],
        secrets: 'encrypt',
      });
      // The sync scenario's folder took only MOCK_SYNC_PASSPHRASE; this one has no verifier yet.
      await expect(core.sync.setPassphrase({ passphrase: PASSPHRASE })).resolves.toMatchObject({
        hasPassphrase: true,
      });
    },
    { mockOnly: '5.20' },
  );

  test(
    'resolve applies a hold',
    async (ctx) => {
      const core = withHolds(ctx);
      const { items } = await core.sync.items();
      const hold = items.find((item) => item.type === 'held' && item.reasons.includes('endpointWithSecret'));
      expect(hold).toBeDefined();
      const status = await core.sync.resolve({ itemIds: [hold!.id], keep: 'remote' });
      expect(status.items).toEqual({ conflicts: 1, held: 1 });
      expect((await core.sync.items()).items.map((item) => item.id)).not.toContain(hold!.id);
      await expect(core.sync.resolve({ itemIds: [hold!.id], keep: 'remote' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    { mockOnly: '5.20' },
  );

  test(
    'resolve keeps this computer for a hold',
    async (ctx) => {
      const core = withHolds(ctx);
      const { items } = await core.sync.items();
      const hold = items.find((item) => item.type === 'held' && item.reasons.includes('runsCode'));
      expect(hold).toBeDefined();
      expect((await core.sync.resolve({ itemIds: [hold!.id], keep: 'local' })).items).toEqual({
        conflicts: 1,
        held: 1,
      });
    },
    { mockOnly: '5.20' },
  );

  test(
    'broadcasts sync.changed',
    async ({ core, openWindow, chooseFiles }) => {
      const other = openWindow('w2');
      const changed = new Promise<string>((resolve) => {
        const off = other.on('sync.changed', (status) => {
          off();
          resolve(status.state);
        });
      });
      await on(core, chooseFiles);
      await expect(changed).resolves.toBe('needsPassphrase');
      await expect(core.sync.now()).resolves.toMatchObject({ state: 'needsPassphrase' });
      await core.sync.disable();
      await expect(core.sync.now()).rejects.toMatchObject({ code: 'UNSUPPORTED' });
    },
  );
});
