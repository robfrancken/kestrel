import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { ORIGIN, siteDraft, systemWorld } from './system-world';

// The system-change engine (sites Phase 3 plan §3.2.1): preview, then apply bound to the preview's hash, approved at
// the provision rung (confirm on local), with one OS prompt; read back before anything is recorded; undone from the
// record, removing only what is still {brand}'s. Shown here with macOS's resolver file, and Linux's manual path.

const RESOLVER = '/etc/resolver/test';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function darwin() {
  const world = systemWorld({ platform: 'darwin' });
  world.store.sites.insert(siteDraft('shop'));
  return world;
}

describe('the system-change engine', () => {
  it('refuses an apply whose hash isn’t the current preview’s, before asking anything', async () => {
    const { system, calls } = darwin();

    await expect(system.apply('testNames', 'c'.repeat(64), ORIGIN)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { riskClass: 'provision', target: 'testNames', reason: 'mismatch' },
    });
    expect(calls.approve).toEqual([]);
    expect(calls.elevate).toEqual([]);
  });

  it('applies the previewed steps after the provision approval, reads them back, then records them', async () => {
    const { system, calls, files, store } = darwin();
    const preview = await system.preview('testNames', false);

    const change = await system.apply('testNames', preview.previewHash, ORIGIN);

    expect(change).toMatchObject({
      kind: 'testNames',
      state: 'on',
      mechanism: 'resolverFile',
      problem: null,
    });
    expect(calls.approve).toEqual([
      expect.objectContaining({
        applet: 'sites',
        riskClass: 'provision',
        target: 'testNames',
        previewHash: preview.previewHash,
        atLeast: 'confirm',
      }),
    ]);
    expect(calls.elevate).toEqual([preview.steps]);
    const written = files.get(RESOLVER) ?? '';
    expect(store.siteSystemChanges.get('testNames')).toMatchObject({
      mechanism: 'resolverFile',
      steps: [{ action: 'writeFile', path: RESOLVER, sha256: sha256(written) }],
      appliedAt: '2026-10-27T10:00:00.000Z',
    });
    expect(calls.changed).toEqual(['testNames']);
  });

  it('records nothing when the OS prompt is cancelled, the read-back fails, or the file changed', async () => {
    for (const [outcome, writes, problem] of [
      ['cancelled', true, 'elevationCancelled'],
      ['done', false, 'elevationFailed'],
      ['failed', true, 'elevationFailed'],
      ['changedOutside', true, 'changedOutside'],
    ] as const) {
      const { system, elevation, store, calls } = darwin();
      elevation.outcome = outcome;
      elevation.writes = writes;
      const preview = await system.preview('testNames', false);

      const change = await system.apply('testNames', preview.previewHash, ORIGIN);

      expect(change, outcome).toMatchObject({ state: 'off', problem });
      expect(store.siteSystemChanges.get('testNames'), outcome).toBeNull();
      expect(calls.changed, outcome).toEqual([]);
      expect((await system.list()).find((row) => row.kind === 'testNames')?.state).toBe('off');
    }
  });

  it('undoes from the record, removing the file only while it is still the one written', async () => {
    const { system, files, store } = darwin();
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    const written = files.get(RESOLVER) ?? '';

    const undo = await system.preview('testNames', true);
    expect(undo.steps).toEqual([
      { action: 'removeFile', path: RESOLVER, expectSha256: sha256(written), admin: true },
    ]);
    expect(await system.undo('testNames', undo.previewHash, ORIGIN)).toMatchObject({
      state: 'off',
      problem: null,
    });
    expect(files.has(RESOLVER)).toBe(false);
    expect(store.siteSystemChanges.get('testNames')).toBeNull();
  });

  it('shows a file changed by hand as drifted, and its undo leaves that file alone', async () => {
    const { system, files, store } = darwin();
    await system.apply('testNames', (await system.preview('testNames', false)).previewHash, ORIGIN);
    files.set(RESOLVER, 'nameserver 10.0.0.1\n');

    expect((await system.list()).find((row) => row.kind === 'testNames')?.state).toBe('drifted');
    const undo = await system.preview('testNames', true);
    expect(undo.steps).toEqual([]);
    await system.undo('testNames', undo.previewHash, ORIGIN);

    expect(files.get(RESOLVER)).toBe('nameserver 10.0.0.1\n');
    expect(store.siteSystemChanges.get('testNames')).toBeNull();
  });

  it('never overwrites a file that appeared between the preview and the apply', async () => {
    const { system, files, calls } = darwin();
    const preview = await system.preview('testNames', false);
    files.set(RESOLVER, 'nameserver 127.0.0.1\n# puma-dev\n');

    await expect(system.apply('testNames', preview.previewHash, ORIGIN)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ownedByAnotherTool' },
    });
    expect(calls.elevate).toEqual([]);
    expect(files.get(RESOLVER)).toBe('nameserver 127.0.0.1\n# puma-dev\n');
  });

  it('stops at a file it can’t read, never taking it for a missing one', async () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const { system, calls } = systemWorld({
      platform: 'win32',
      files: { [hosts]: 'x' },
      unreadable: [hosts],
    });

    await expect(system.preview('testNames', false)).rejects.toMatchObject({ code: 'IO_ERROR' });
    expect(calls.elevate).toEqual([]);
  });

  it('refuses to plan a file larger than a preview can show, instead of writing part of it', async () => {
    const hosts = 'C:\\Windows\\System32\\drivers\\etc\\hosts';
    const { system, store } = systemWorld({ platform: 'win32', files: { [hosts]: '# x\n'.repeat(20_000) } });
    store.sites.insert(siteDraft('shop'));

    await expect(system.preview('testNames', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'tooLarge' },
    });
  });

  it('lists the three kinds; the CA’s trust and low ports arrive with WP 13.16d', async () => {
    const { system } = darwin();

    const changes = await system.list();

    expect(changes.map((change) => [change.kind, change.available, change.state])).toEqual([
      ['testNames', true, 'off'],
      ['caTrust', false, 'off'],
      ['lowPorts', false, 'off'],
    ]);
    await expect(system.preview('caTrust', false)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
  });
});

describe('the manual path (Linux without pkexec)', () => {
  const DROP_IN = /^\/etc\/systemd\/resolved\.conf\.d\/60-.+-test\.conf$/;

  function linux() {
    const world = systemWorld({
      platform: 'linux',
      resolvConf: '/run/systemd/resolve/stub-resolv.conf',
      resolvectl: true,
      pkexec: false,
    });
    world.store.sites.insert(siteDraft('shop'));
    return world;
  }

  it('previews the script to run with sudo, and apply asks nothing', async () => {
    const { system, calls } = linux();
    const preview = await system.preview('testNames', false);

    expect(preview.manual).toBe(true);
    expect(preview.script).toContain('base64 -d');
    expect(await system.apply('testNames', preview.previewHash, ORIGIN)).toMatchObject({
      state: 'off',
      problem: 'noElevation',
      detail: { manual: true },
    });
    expect(calls.approve).toEqual([]);
    expect(calls.elevate).toEqual([]);
  });

  it('records the change when Check finds the script ran, bound to the preview the user saw', async () => {
    const { system, files, store } = linux();
    const preview = await system.preview('testNames', false);
    await expect(system.check('testNames', 'd'.repeat(64))).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
    });
    expect((await system.check('testNames', preview.previewHash)).state).toBe('off');

    // The user ran the script with sudo.
    for (const step of preview.steps) if (step.action === 'writeFile') files.set(step.path, step.content);

    expect(await system.check('testNames', preview.previewHash)).toMatchObject({
      state: 'on',
      mechanism: 'resolvedDropIn',
    });
    expect(store.siteSystemChanges.get('testNames')?.steps[0]).toMatchObject({
      path: expect.stringMatching(DROP_IN) as string,
    });
  });
});
