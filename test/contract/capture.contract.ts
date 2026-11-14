import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { CAPTURE_REDACTED, CAPTURE_REDACTED_HEADERS, type CapturedRequest } from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { afterAll, expect } from 'vitest';

import { chosenFolder, contract, nextEvent, type TargetName } from './_harness';

// capture.* (capture and snapshot design §8, 2.34.0). Owner: WP 13.20d. Every param is bounded, so the cases that
// check bounds run on both targets now: the RPC server refuses them before any handler. The rest run on the mock until
// 13.20d, which drives the site's requests through the router (and, at `full`, its PHP processes) to record them.

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const REQUEST_ID = 'r_0192f3a47b2c7d4e8f901a2b3c4d5e6f';

/** A Laravel site: the mock's shop fixture, or a folder that looks like one on the core. */
async function laravelSite(core: CoreClient, target: TargetName): Promise<string> {
  let rootPath = '/Users/dev/Code/shop';
  if (target === 'core') {
    rootPath = mkdtempSync(path.join(tmpdir(), 'suite-contract-capture-'));
    dirs.push(rootPath);
    mkdirSync(path.join(rootPath, 'public'));
    writeFileSync(path.join(rootPath, 'artisan'), '#!/usr/bin/env php\n<?php\n');
    writeFileSync(path.join(rootPath, 'composer.json'), '{"require":{"laravel/framework":"^11.0"}}');
    writeFileSync(path.join(rootPath, 'public', 'index.php'), '<?php echo "ok";');
    await chosenFolder(core, rootPath);
  }
  return (await core.sites.create({ rootPath })).id;
}

async function everyRecord(core: CoreClient, siteId: string): Promise<CapturedRequest[]> {
  const { items } = await core.capture.requests.list({ siteId, filter: { hideAssets: false } });
  return Promise.all(items.map(({ requestId }) => core.capture.requests.get({ requestId })));
}

/** Secrets as they would look unredacted: a session cookie, a bearer token, a JWT, an APP_KEY. */
const SECRET_SHAPES = [
  /laravel_session=(?!\[redacted\])/i,
  /Bearer\s+(?!\[redacted\])\S/i,
  /eyJ[\w-]{8,}\./,
  /base64:[A-Za-z0-9+/=]{20,}/,
];

const MOCK = { mockOnly: '13.20d' } as const;

contract('capture', ({ test }) => {
  test('refuses unbounded params before anything runs', async ({ core }) => {
    const refused = (call: Promise<unknown>) => expect(call).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await refused(core.capture.requests.list({ siteId: 's', limit: 201 }));
    await refused(core.capture.requests.list({ siteId: 'x'.repeat(65) }));
    await refused(core.capture.requests.list({ siteId: 's', filter: { text: 't'.repeat(257) } }));
    await refused(core.capture.requests.list({ siteId: 's', since: 'yesterday' }));
    await refused(core.capture.requests.get({ requestId: '../r_1' }));
    await refused(
      core.capture.export({ requestIds: Array.from({ length: 201 }, () => REQUEST_ID), path: '/tmp' }),
    );
    await refused(core.capture.export({ requestIds: [REQUEST_ID], path: 'relative/folder' }));
  });

  test('never sets full without the inspector’s press', async ({ core }) => {
    await expect(core.capture.mode.set({ siteId: 's', mode: 'full' } as never)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
    });
    await expect(
      core.capture.mode.set({ siteId: 's', mode: 'full', explained: false } as never),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test(
    'starts a Laravel site at http, and records the app side after the press',
    async ({ core, target, openWindow }) => {
      const siteId = await laravelSite(core, target);
      expect(await core.capture.mode.get({ siteId })).toEqual({
        mode: 'http',
        appSupported: true,
        reason: null,
      });
      const added = nextEvent(openWindow('other'), 'capture.requests.added', 5_000);
      await core.capture.mode.set({ siteId, mode: 'full', explained: true });
      expect((await core.capture.mode.get({ siteId })).mode).toBe('full');
      expect(await added).toMatchObject({ siteId });
      const app = (await everyRecord(core, siteId)).filter((r) => r.app);
      expect(app.length).toBeGreaterThan(0);
      expect(app.some((r) => r.queries.length > 0)).toBe(true);
    },
    MOCK,
  );

  test(
    'keeps no cookie, token or .env secret in any record',
    async ({ core, target }) => {
      const siteId = await laravelSite(core, target);
      await core.capture.mode.set({ siteId, mode: 'full', explained: true });
      const records = await everyRecord(core, siteId);
      expect(records.length).toBeGreaterThan(0);
      const never: readonly string[] = CAPTURE_REDACTED_HEADERS;
      for (const record of records) {
        for (const [name, value] of [...record.request.headers, ...(record.response?.headers ?? [])])
          if (never.includes(name.toLowerCase())) expect(value, name).toBe(CAPTURE_REDACTED);
        const text = JSON.stringify(record);
        for (const shape of SECRET_SHAPES) expect(text, String(shape)).not.toMatch(shape);
      }
    },
    MOCK,
  );

  test(
    'lists newest first without assets, gets a record whole, and clears the site',
    async ({ core, target }) => {
      const siteId = await laravelSite(core, target);
      const { items } = await core.capture.requests.list({ siteId });
      expect(items.length).toBeGreaterThan(0);
      expect(items.every((item) => !item.asset && item.siteId === siteId)).toBe(true);
      const times = items.map((item) => item.startedAt);
      expect(times).toEqual([...times].sort().reverse());
      expect(await core.capture.requests.get({ requestId: items[0]!.requestId })).toMatchObject(items[0]!);
      await core.capture.requests.clear({ siteId });
      expect(await core.capture.requests.list({ siteId })).toEqual({ items: [], next: null, dropped: 0 });
      await expect(core.capture.requests.get({ requestId: items[0]!.requestId })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      });
    },
    MOCK,
  );

  test('answers NOT_FOUND for an unknown site or request', async ({ core }) => {
    await expect(core.capture.mode.get({ siteId: 'nope' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(core.capture.requests.get({ requestId: REQUEST_ID })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  test('starts a Laravel site at http, and refuses full where the app side can’t record', async ({
    core,
    target,
  }) => {
    const siteId = await laravelSite(core, target);
    expect(await core.capture.mode.get({ siteId })).toEqual({
      mode: 'http',
      appSupported: true,
      reason: null,
    });
    expect(await core.capture.requests.list({ siteId, filter: { text: 'no-such-path' } })).toMatchObject({
      items: [],
      next: null,
    });
    await core.capture.mode.set({ siteId, mode: 'off' });
    expect((await core.capture.mode.get({ siteId })).mode).toBe('off');

    const plain =
      target === 'core' ? mkdtempSync(path.join(tmpdir(), 'suite-contract-plain-')) : '/Users/dev/Code/blog';
    if (target === 'core') {
      dirs.push(plain);
      mkdirSync(path.join(plain, 'public'));
      writeFileSync(path.join(plain, 'public', 'index.php'), '<?php echo "ok";');
      await chosenFolder(core, plain);
    }
    const blogId = (await core.sites.create({ rootPath: plain })).id;
    expect(await core.capture.mode.get({ siteId: blogId })).toMatchObject({ appSupported: false });
    await expect(
      core.capture.mode.set({ siteId: blogId, mode: 'full', explained: true }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'appUnsupported' } });
  });
});
