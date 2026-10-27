import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { systemService } from '#core/applets/sites/system/changes';
import { branchOf, ORIGIN, siteDraft, systemWorld, type WorldOptions } from './system-world';

// `.test` names (sites Phase 3 plan §3.2.2): macOS's resolver file, a systemd-resolved drop-in, or a block in the
// hosts file (Q7) for main sites only. The responder runs while a resolver points at it; under the hosts block a site
// added later stays off it until the user updates the file, and nothing prompts by itself.

const HOSTS = '/etc/hosts';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const WINDOWS_HOSTS = 'C:\\Windows\\System32\\drivers\\etc\\hosts';

function world(options: WorldOptions) {
  const made = systemWorld(options);
  const shop = made.store.sites.insert(siteDraft('shop'));
  made.store.sites.insert(siteDraft('shop-feature-x', branchOf(shop.id)));
  return made;
}

describe('.test names, by platform', () => {
  it('macOS: a resolver file pointing at the responder', async () => {
    const { system } = world({ platform: 'darwin' });

    const preview = await system.preview('testNames', false);

    expect(preview.mechanism).toBe('resolverFile');
    expect(preview.steps).toEqual([
      { action: 'writeFile', path: '/etc/resolver/test', content: expect.any(String) as string, admin: true },
    ]);
    const [step] = preview.steps;
    const content = step?.action === 'writeFile' ? step.content : '';
    expect(content).toContain(brand.name);
    expect(content).toMatch(/^nameserver 127\.0\.0\.1$/m);
    expect(content).toMatch(/^port 15353$/m);
  });

  it('Linux with systemd-resolved: a drop-in, then a restart of resolved', async () => {
    const { system } = world({
      platform: 'linux',
      resolvConf: '/run/systemd/resolve/stub-resolv.conf',
      resolvectl: true,
    });

    const preview = await system.preview('testNames', false);

    expect(preview.mechanism).toBe('resolvedDropIn');
    expect(preview.steps).toEqual([
      {
        action: 'writeFile',
        path: `/etc/systemd/resolved.conf.d/60-${brand.executableName}-test.conf`,
        content: expect.stringContaining('[Resolve]\nDNS=127.0.0.1:15353\nDomains=~test\n') as string,
        admin: true,
      },
      { action: 'run', argv: ['systemctl', 'restart', 'systemd-resolved'], admin: true },
    ]);
  });

  it('Linux without it, and Windows: the hosts block, main sites only', async () => {
    for (const [options, hosts] of [
      [
        {
          platform: 'linux',
          resolvConf: '/etc/resolv.conf',
          resolvectl: false,
          files: { [HOSTS]: '127.0.0.1 localhost\n' },
        },
        HOSTS,
      ],
      [{ platform: 'win32', files: { [WINDOWS_HOSTS]: '127.0.0.1 localhost\r\n' } }, WINDOWS_HOSTS],
    ] as const) {
      const { system } = world(options);

      const preview = await system.preview('testNames', false);

      expect(preview.mechanism, options.platform).toBe('hostsBlock');
      const [step] = preview.steps;
      expect(step).toMatchObject({ action: 'replaceFile', path: hosts, admin: true });
      const content = step?.action === 'replaceFile' ? step.content : '';
      expect(content).toContain('127.0.0.1 shop.test');
      expect(content).not.toContain('feature-x');
    }
  });
});

describe('the responder', () => {
  it('runs while a resolver points at it: on with the change, off with its undo, and at the next start', async () => {
    const { system, calls, deps } = world({ platform: 'darwin' });

    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    expect(calls.responder).toEqual(['start 15353']);
    await system.undo('testNames', (await system.preview('testNames', true)).previewHash, ORIGIN);
    expect(calls.responder).toEqual(['start 15353', 'stop']);

    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    calls.responder.length = 0;
    await systemService(deps).start();
    expect(calls.responder).toEqual(['start 15353']);
  });

  it('never runs for the hosts block', async () => {
    const { system, calls } = world({ platform: 'win32', files: { [WINDOWS_HOSTS]: '' } });

    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);

    expect(calls.responder).toEqual([]);
  });
});

describe('the hosts block after a new site', () => {
  it('leaves a main site added later out of the file until the user updates it, prompting nothing', async () => {
    const { system, store, calls } = world({ platform: 'win32', files: { [WINDOWS_HOSTS]: '' } });
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    const prompts = calls.elevate.length;

    store.sites.insert(siteDraft('blog'));

    const listed = (await system.list()).find((change) => change.kind === 'testNames');
    expect(listed).toMatchObject({ state: 'on', detail: { names: ['shop.test'] } });
    expect(calls.elevate).toHaveLength(prompts);
    const update = await system.preview('testNames', false);
    const [step] = update.steps;
    expect(step?.action === 'replaceFile' ? step.content : '').toContain('127.0.0.1 blog.test');
  });
});

describe('a file that is already there (security review of #337)', () => {
  const RESOLVER = '/etc/resolver/test';

  it('refuses a resolver file another tool owns, and never takes it over', async () => {
    const valet = 'nameserver 127.0.0.1\n';
    const { system, calls, files } = world({ platform: 'darwin', files: { [RESOLVER]: valet } });

    await expect(system.preview('testNames', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ownedByAnotherTool' },
    });
    expect(calls.elevate).toEqual([]);
    expect(files.get(RESOLVER)).toBe(valet);
  });

  it('uses a resolver file that already points at the responder as it is, and its Undo leaves it', async () => {
    const theirs = 'nameserver 127.0.0.1\nport 15353\n';
    const { system, files, calls } = world({ platform: 'darwin', files: { [RESOLVER]: theirs } });

    const preview = await system.preview('testNames', false);
    expect(preview.steps).toEqual([]);
    expect(await system.apply('testNames', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(calls.responder).toEqual(['start 15353']);

    const undo = await system.preview('testNames', true);
    expect(undo.steps).toEqual([]);
    await system.undo('testNames', undo.previewHash, ORIGIN);
    expect(files.get(RESOLVER)).toBe(theirs);
  });

  it('rewrites its own resolver file, compare-and-swap, when the port changes', async () => {
    const { system, files, store } = world({ platform: 'darwin' });
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    const before = files.get(RESOLVER) ?? '';

    store.settings.set('sites.dnsPort', 15354);
    const again = await system.preview('testNames', false);

    expect(again.steps).toEqual([
      expect.objectContaining({ action: 'replaceFile', path: RESOLVER, expectSha256: sha256(before) }),
    ]);
    await system.apply('testNames', again.previewHash, ORIGIN);
    expect(files.get(RESOLVER)).toMatch(/^port 15354$/m);
    // Its record now names the new bytes, so Undo still removes it.
    expect((await system.preview('testNames', true)).steps).toEqual([
      expect.objectContaining({ action: 'removeFile', path: RESOLVER }),
    ]);
  });

  it('Linux in uplink mode bypasses resolved, so it uses the hosts block', async () => {
    const { system } = world({
      platform: 'linux',
      resolvConf: '/run/systemd/resolve/resolv.conf',
      resolvectl: true,
      files: { [HOSTS]: '127.0.0.1 localhost\n' },
    });

    expect((await system.preview('testNames', false)).mechanism).toBe('hostsBlock');
  });

  it('refuses to switch mechanism while one is on: Undo it first', async () => {
    const options: WorldOptions = {
      platform: 'linux',
      resolvConf: '/run/systemd/resolve/stub-resolv.conf',
      resolvectl: true,
      files: { [HOSTS]: '127.0.0.1 localhost\n' },
    };
    const { system, deps } = world(options);
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);

    deps.probe.resolvConf = () => Promise.resolve('/etc/resolv.conf');

    await expect(system.preview('testNames', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'mechanismChanged' },
    });
  });

  it('Undo of a hosts block edited by hand removes only the markers and its own lines', async () => {
    const { system, files } = world({
      platform: 'win32',
      files: { [WINDOWS_HOSTS]: '127.0.0.1 localhost\r\n' },
    });
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    const edited = (files.get(WINDOWS_HOSTS) ?? '').replace(
      '127.0.0.1 shop.test\r\n',
      '127.0.0.1 shop.test\r\n10.0.0.9 mine.test\r\n',
    );
    files.set(WINDOWS_HOSTS, edited);
    expect((await system.list()).find((change) => change.kind === 'testNames')?.state).toBe('drifted');

    await system.undo('testNames', (await system.preview('testNames', true)).previewHash, ORIGIN);

    expect(files.get(WINDOWS_HOSTS)).toBe('127.0.0.1 localhost\r\n10.0.0.9 mine.test\r\n');
  });
});
