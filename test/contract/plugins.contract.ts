import type { CoreEvents } from '@suite/contracts';
import { createMockCore } from '@suite/mock-core';
import type { CoreClient } from '@suite/rpc';
import { expect, onTestFinished } from 'vitest';

import { contract, type ContractContext } from './_harness';

// plugins.* (WP 5.2, 2.48.0, 02 §5.ay): the driver registry, installs behind main's trust prompt, and uninstall. On
// the mock, its `plugins` scenario (five listed drivers, csv-files installed at 0.1.0); the core serves them from WP 5.2
// PR 7, so every case is mock-only until then. The harness's main stand-in approves every trust prompt but
// decline-me's.

function withPlugins({ target }: ContractContext): CoreClient {
  if (target !== 'mock') throw new Error('The core has no plugin manager until WP 5.2 PR 7');
  const mock = createMockCore({ scenario: 'plugins', validateResults: true });
  onTestFinished(() => mock.close());
  return mock.createClient({ windowId: 'contract', validateResults: true });
}

/** Resolves with the first `event` payload that `match` accepts. */
function nextMatching<E extends keyof CoreEvents>(
  core: CoreClient,
  name: E,
  match: (payload: CoreEvents[E]) => boolean,
): Promise<CoreEvents[E]> {
  return new Promise((resolve) => {
    const off = core.on(name, (payload) => {
      if (!match(payload as CoreEvents[E])) return;
      off();
      resolve(payload as CoreEvents[E]);
    });
  });
}

contract('plugins', ({ test }) => {
  test(
    'lists the registry and the installed drivers',
    async (ctx) => {
      const core = withPlugins(ctx);
      const index = await core.plugins.index({ refresh: 'stale' });
      expect(index.plugins.length).toBeGreaterThan(0);
      const installed = await core.plugins.installed({});
      expect(installed.find((p) => p.id === 'csv-files')).toMatchObject({ status: 'ready', update: '0.2.0' });
    },
    { mockOnly: '5.2' },
  );

  test(
    'install asks main once per driver and cancels on decline',
    async (ctx) => {
      const core = withPlugins(ctx);
      const done = nextMatching(core, 'plugins.progress', (p) => p.state === 'done');
      const { installId } = await core.plugins.install({
        id: 'csv-files',
        version: '0.2.0',
        windowId: 'contract',
      });
      expect(await done).toMatchObject({ installId, step: 'place', state: 'done' });
      await expect(
        core.plugins.install({ id: 'decline-me', version: '0.1.0', windowId: 'contract' }),
      ).rejects.toMatchObject({ code: 'PROMPT_CANCELLED' });
    },
    { mockOnly: '5.2' },
  );

  test(
    'a checksum mismatch fails the install with checksumMismatch',
    async (ctx) => {
      const core = withPlugins(ctx);
      const failed = nextMatching(core, 'plugins.progress', (p) => p.state === 'failed');
      await core.plugins.install({ id: 'duck-tales', version: '0.0.9', windowId: null });
      expect(await failed).toMatchObject({ problem: 'checksumMismatch' });
    },
    { mockOnly: '5.2' },
  );

  test(
    'installFile needs a plugin grant',
    async (ctx) => {
      const core = withPlugins(ctx);
      await expect(
        core.plugins.installFile({ path: '/tmp/never-chosen.suitedriver', windowId: null }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'notChosen' } });
    },
    { mockOnly: '5.2' },
  );

  test(
    'uninstall removes the driver from drivers.list and broadcasts plugins.changed',
    async (ctx) => {
      const core = withPlugins(ctx);
      expect((await core.drivers.list()).some((d) => d.engine === 'csv')).toBe(true);
      const changed = nextMatching(core, 'plugins.changed', (p) => p.ids.includes('csv-files'));
      await core.plugins.uninstall({ id: 'csv-files' });
      expect(await changed).toEqual({ ids: ['csv-files'] });
      expect((await core.drivers.list()).some((d) => d.engine === 'csv')).toBe(false);
    },
    { mockOnly: '5.2' },
  );
});
