import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

import { brand } from '@suite/brand';
import { describe, expect, it } from 'vitest';

import { renderScript } from '#core/applets/sites/system/elevate';
import { systemService } from '#core/applets/sites/system/changes';
import { portsPaths } from '#core/applets/sites/system/ports';
import { ORIGIN, systemWorld } from './system-world';

// Ports 80 and 443 (sites Phase 3 plan §3.2.4, WP 13.16d). On Linux a sysctl drop-in lets every program bind ports 80
// and up; the value before is read from /proc, recorded, and restored exactly by Undo. macOS and Windows need no system
// change: the toggle probes both ports and sets the router's two settings. Nothing here runs elevated.

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const parses = (script: string) => spawnSync('bash', ['-n'], { input: script }).status === 0;
const DROP_IN = `/etc/sysctl.d/60-${brand.executableName}-sites-ports.conf`;
const PROC = '/proc/sys/net/ipv4/ip_unprivileged_port_start';
const ports = (store: ReturnType<typeof systemWorld>['store']) => {
  const settings = store.settings.get();
  return [settings['sites.routerPort'], settings['sites.httpsPort']];
};

describe('Linux: the sysctl drop-in', () => {
  function linux(previous = '1024') {
    return systemWorld({ platform: 'linux', files: { [PROC]: `${previous}\n` } });
  }

  it('writes the drop-in and sets the value now, records the value before, and moves the router to 80 and 443', async () => {
    const { system, store, files } = linux();
    const preview = await system.preview('lowPorts', false);
    expect(preview.mechanism).toBe('sysctl');
    expect(preview.steps).toEqual([
      {
        action: 'writeFile',
        path: DROP_IN,
        content: expect.stringContaining(
          '# Undo restores 1024\nnet.ipv4.ip_unprivileged_port_start = 80\n',
        ) as string,
        admin: true,
      },
      { action: 'run', argv: ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=80'], admin: true },
    ]);

    expect(await system.apply('lowPorts', preview.previewHash, ORIGIN)).toMatchObject({
      available: true,
      state: 'on',
      mechanism: 'sysctl',
    });
    expect(store.siteSystemChanges.get('lowPorts')?.details.previous).toBe(1024);
    expect(files.get(PROC)).toBe('80\n');
    expect(ports(store)).toEqual([80, 443]);
  });

  it('restores the recorded value exactly, removes the drop-in, and moves the router back', async () => {
    const { system, store, files } = linux('1000');
    await system.apply('lowPorts', (await system.preview('lowPorts', false)).previewHash, ORIGIN);
    const written = files.get(DROP_IN)!;
    const undo = await system.preview('lowPorts', true);
    expect(undo.steps).toEqual([
      { action: 'removeFile', path: DROP_IN, expectSha256: sha256(written), admin: true },
      { action: 'run', argv: ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=1000'], admin: true },
    ]);
    expect(await system.undo('lowPorts', undo.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
    expect(files.get(PROC)).toBe('1000\n');
    expect(files.has(DROP_IN)).toBe(false);
    expect(store.siteSystemChanges.get('lowPorts')).toBeNull();
    expect(ports(store)).toEqual([8180, 8443]);
  });

  it('changes nothing on the system when ports 80 and up are already open, and still moves the router', async () => {
    const { system, store, calls } = linux('0');
    const preview = await system.preview('lowPorts', false);
    expect(preview.steps).toEqual([]);
    expect(await system.apply('lowPorts', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(calls.elevate).toEqual([]);
    expect(ports(store)).toEqual([80, 443]);
    expect((await system.preview('lowPorts', true)).steps).toEqual([]);
  });

  it('adopts its own drop-in from a run by hand that was never recorded, so Undo still restores the value (#348)', async () => {
    const world = systemWorld({ platform: 'linux', files: { [PROC]: '1024\n' }, pkexec: false });
    const shown = await world.system.preview('lowPorts', false);
    // The user ran the script with sudo; then the app restarted before Check, so the preview is gone.
    for (const step of shown.steps) if (step.action === 'writeFile') world.files.set(step.path, step.content);
    world.files.set(PROC, '80\n');
    const restarted = systemService(world.deps);

    const again = await restarted.preview('lowPorts', false);
    const written = world.files.get(DROP_IN)!;
    expect(again.steps).toEqual([
      { action: 'replaceFile', path: DROP_IN, content: written, expectSha256: sha256(written), admin: true },
    ]);
    expect(await restarted.check('lowPorts', again.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(world.store.siteSystemChanges.get('lowPorts')?.details.previous).toBe(1024);

    expect((await restarted.preview('lowPorts', true)).steps).toEqual([
      { action: 'removeFile', path: DROP_IN, expectSha256: sha256(written), admin: true },
      { action: 'run', argv: ['sysctl', '-w', 'net.ipv4.ip_unprivileged_port_start=1024'], admin: true },
    ]);
  });

  it('leaves a drop-in another tool wrote alone', async () => {
    const { system } = systemWorld({
      platform: 'linux',
      files: { [PROC]: '80\n', [DROP_IN]: 'net.ipv4.ip_unprivileged_port_start = 0\n' },
    });
    await expect(system.preview('lowPorts', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'ownedByAnotherTool' },
    });
  });

  it('renders the elevated script so it parses', async () => {
    const { system } = linux();
    const preview = await system.preview('lowPorts', false);
    expect(parses(renderScript(preview.steps, 'linux', portsPaths()))).toBe(true);
  });
});

describe('macOS and Windows: the toggle', () => {
  it.each(['darwin', 'win32'] as const)(
    '%s: needs no system change, and sets the two ports',
    async (platform) => {
      const { system, store, calls } = systemWorld({ platform });
      expect((await system.list()).find((change) => change.kind === 'lowPorts')).toMatchObject({
        available: false,
        state: 'off',
        mechanism: null,
      });
      const preview = await system.preview('lowPorts', false);
      expect(preview).toMatchObject({ steps: [], mechanism: null, manual: false, script: null });

      expect(await system.apply('lowPorts', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
      expect(ports(store)).toEqual([80, 443]);
      expect(calls.approve).toEqual([]);
      expect(calls.elevate).toEqual([]);

      const undo = await system.preview('lowPorts', true);
      expect(await system.undo('lowPorts', undo.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
      expect(ports(store)).toEqual([8180, 8443]);
    },
  );

  it('refuses port 80 when another program holds it, and changes nothing', async () => {
    const { system, store } = systemWorld({ platform: 'darwin', busyPorts: [80] });
    const preview = await system.preview('lowPorts', false);
    expect(await system.apply('lowPorts', preview.previewHash, ORIGIN)).toMatchObject({
      state: 'off',
      problem: 'portBusy',
    });
    expect(ports(store)).toEqual([8180, 8443]);
  });
});
