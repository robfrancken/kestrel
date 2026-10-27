import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { SystemStep } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { renderScript } from '#core/applets/sites/system/elevate';
import { trustPaths } from '#core/applets/sites/system/trust';
import { windowsSystemProgram } from '#core/util/which';
import { ORIGIN, realCa, systemWorld, type WorldOptions } from './system-world';

// The local CA's trust (sites Phase 3 plan §3.2.3, WP 13.16d): the user's login keychain on macOS and current-user root
// store on Windows, with no admin and the OS's own prompt; on Linux the system store behind one elevated script, then
// each NSS database as the user. The root travels inside the script; Undo works from the recorded fingerprint, serial
// and SHA-1, and destroys the CA's key. Nothing here runs elevated, or touches the real system.

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const parses = (script: string) => spawnSync('bash', ['-n'], { input: script }).status === 0;
const NSS_NAME = `${brand.name} sites CA`;
const exe = brand.executableName;
const ca = realCa();

function world(options: WorldOptions) {
  return systemWorld(options);
}

describe('macOS: the login keychain', () => {
  const KEYCHAIN = '/Users/ana/Library/Keychains/login.keychain-db';
  const PEM = `/Users/ana/Library/Application Support/suite/sites/ca-${ca.fingerprint}.pem`;

  it('trusts the root as the user, with no administrator prompt, and records what Undo needs', async () => {
    const { system, calls, files, store } = world({ platform: 'darwin' });
    const preview = await system.preview('caTrust', false);

    expect(preview).toMatchObject({ mechanism: 'userKeychain', manual: false, script: null });
    expect(preview.steps).toEqual([
      { action: 'writeFile', path: PEM, content: ca.rootPem, admin: false },
      {
        action: 'run',
        argv: ['/usr/bin/security', 'add-trusted-cert', '-r', 'trustRoot', '-k', KEYCHAIN, PEM],
        admin: false,
      },
      { action: 'removeFile', path: PEM, expectSha256: sha256(ca.rootPem), admin: false },
    ]);

    const change = await system.apply('caTrust', preview.previewHash, ORIGIN);

    expect(change).toMatchObject({
      state: 'on',
      mechanism: 'userKeychain',
      detail: { fingerprint: ca.fingerprint },
    });
    expect(calls.approve).toEqual([expect.objectContaining({ riskClass: 'provision', target: 'caTrust' })]);
    expect(calls.elevate).toEqual([]);
    expect(calls.user).toEqual([preview.steps]);
    expect(files.has(PEM)).toBe(false);
    expect(store.siteSystemChanges.get('caTrust')?.details).toEqual({
      fingerprint: ca.fingerprint,
      serial: ca.serial,
      sha1: ca.sha1,
    });
    expect(calls.changed).toEqual(['caTrust']);
  });

  it('undoes with the recorded certificate, then destroys the CA', async () => {
    const { system, calls, store } = world({ platform: 'darwin' });
    await system.apply('caTrust', (await system.preview('caTrust', false)).previewHash, ORIGIN);
    const undo = await system.preview('caTrust', true);

    expect(undo.steps).toEqual([
      { action: 'writeFile', path: PEM, content: ca.rootPem, admin: false },
      { action: 'run', argv: ['/usr/bin/security', 'remove-trusted-cert', PEM], admin: false },
      { action: 'removeFile', path: PEM, expectSha256: sha256(ca.rootPem), admin: false },
      {
        action: 'run',
        argv: ['/usr/bin/security', 'delete-certificate', '-Z', ca.sha1, KEYCHAIN],
        admin: false,
      },
    ]);
    expect(await system.undo('caTrust', undo.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
    expect(store.siteSystemChanges.get('caTrust')).toBeNull();
    expect(calls.destroyed).toBe(1);
    expect(calls.changed).toEqual(['caTrust', 'caTrust']);
  });

  it('undoes by the recorded SHA-1 when the CA is no longer the one trusted', async () => {
    const { system, ca: current } = world({ platform: 'darwin' });
    await system.apply('caTrust', (await system.preview('caTrust', false)).previewHash, ORIGIN);
    current.current = realCa('rotated');

    expect((await system.preview('caTrust', true)).steps).toEqual([
      {
        action: 'run',
        argv: ['/usr/bin/security', 'delete-certificate', '-Z', ca.sha1, KEYCHAIN],
        admin: false,
      },
    ]);
  });

  it('records nothing when the user cancels macOS’s own prompt', async () => {
    const { system, elevation, store } = world({ platform: 'darwin' });
    elevation.userOutcome = 'cancelled';
    const change = await system.apply(
      'caTrust',
      (await system.preview('caTrust', false)).previewHash,
      ORIGIN,
    );
    expect(change).toMatchObject({ state: 'off', problem: 'elevationCancelled' });
    expect(store.siteSystemChanges.get('caTrust')).toBeNull();
  });
});

describe('Windows: the current user’s root store', () => {
  const CERTUTIL = windowsSystemProgram('certutil.exe');
  const PEM = path.win32.join('C:\\Users\\ana\\AppData\\Roaming\\suite', 'sites', `ca-${ca.fingerprint}.pem`);

  it('adds the root with certutil -user, and removes it by the recorded serial', async () => {
    const { system, calls } = world({ platform: 'win32' });
    const preview = await system.preview('caTrust', false);
    expect(preview.mechanism).toBe('userRootStore');
    expect(preview.steps).toEqual([
      { action: 'writeFile', path: PEM, content: ca.rootPem, admin: false },
      { action: 'run', argv: [CERTUTIL, '-user', '-addstore', 'Root', PEM], admin: false },
      { action: 'removeFile', path: PEM, expectSha256: sha256(ca.rootPem), admin: false },
    ]);
    expect(await system.apply('caTrust', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(calls.elevate).toEqual([]);

    const undo = await system.preview('caTrust', true);
    expect(undo.steps).toEqual([
      { action: 'run', argv: [CERTUTIL, '-user', '-delstore', 'Root', ca.serial], admin: false },
    ]);
    expect(await system.undo('caTrust', undo.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
  });
});

describe('Linux: the system store and NSS databases', () => {
  const STORES = [
    {
      distro: 'Debian and Ubuntu',
      exists: ['/usr/sbin/update-ca-certificates', '/usr/local/share/ca-certificates'],
      anchor: `/usr/local/share/ca-certificates/${exe}-sites.crt`,
      update: ['update-ca-certificates'],
    },
    {
      distro: 'openSUSE',
      exists: ['/usr/sbin/update-ca-certificates', '/etc/pki/trust/anchors'],
      anchor: `/etc/pki/trust/anchors/${exe}-sites.pem`,
      update: ['update-ca-certificates'],
    },
    {
      distro: 'Fedora and RHEL',
      exists: ['/usr/bin/update-ca-trust', '/etc/pki/ca-trust/source/anchors'],
      anchor: `/etc/pki/ca-trust/source/anchors/${exe}-sites.pem`,
      update: ['update-ca-trust', 'extract'],
    },
    {
      distro: 'Arch',
      exists: ['/usr/bin/trust', '/etc/ca-certificates/trust-source/anchors'],
      anchor: `/etc/ca-certificates/trust-source/anchors/${exe}-sites.pem`,
      update: ['trust', 'extract-compat'],
    },
  ];

  it.each(STORES)('picks $distro by the tools present, and writes its anchor as root', async (store) => {
    const { system } = world({ platform: 'linux', exists: store.exists });
    const preview = await system.preview('caTrust', false);
    expect(preview.mechanism).toBe('systemStore');
    expect(preview.steps).toEqual([
      { action: 'writeFile', path: store.anchor, content: ca.rootPem, admin: true },
      { action: 'run', argv: store.update, admin: true },
    ]);
  });

  it('says the distribution is unsupported when none of the tools is there', async () => {
    const { system } = world({ platform: 'linux' });
    await expect(system.preview('caTrust', false)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'unsupportedDistro' },
    });
    expect((await system.list()).find((change) => change.kind === 'caTrust')).toMatchObject({
      state: 'off',
      problem: 'unsupportedDistro',
    });
  });

  const debian = STORES[0]!;
  const NSS = ['/home/ana/.pki/nssdb', '/home/ana/.mozilla/firefox/k2x9.default-release'];
  const PEM = `/home/ana/.config/suite/sites/ca-${ca.fingerprint}.pem`;

  it('adds the root to each NSS database as the user, after the system store, and records them', async () => {
    const { system, calls, store } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
    });
    const preview = await system.preview('caTrust', false);
    const user = preview.steps.filter((step) => !step.admin);
    expect(user).toEqual([
      { action: 'writeFile', path: PEM, content: ca.rootPem, admin: false },
      ...NSS.map((db) => ({
        action: 'run',
        argv: ['/usr/bin/certutil', '-d', `sql:${db}`, '-A', '-t', 'C,,', '-n', NSS_NAME, '-i', PEM],
        admin: false,
      })),
      { action: 'removeFile', path: PEM, expectSha256: sha256(ca.rootPem), admin: false },
    ]);

    const change = await system.apply('caTrust', preview.previewHash, ORIGIN);
    expect(change).toMatchObject({ state: 'on', detail: { fingerprint: ca.fingerprint, nss: 2 } });
    expect(calls.elevate).toEqual([preview.steps.filter((step) => step.admin)]);
    expect(calls.user).toEqual([user]);
    expect(store.siteSystemChanges.get('caTrust')?.details.nss).toEqual(NSS);
  });

  it('skips the NSS databases, and says so, when certutil isn’t installed', async () => {
    const { system } = world({ platform: 'linux', exists: debian.exists, nss: NSS });
    const preview = await system.preview('caTrust', false);
    expect(preview.steps.every((step) => step.admin)).toBe(true);
    expect(await system.apply('caTrust', preview.previewHash, ORIGIN)).toMatchObject({
      state: 'on',
      detail: { nss: 0 },
    });
  });

  it('undoes the recorded anchor and NSS entries, then destroys the CA', async () => {
    const { system, calls, files } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
    });
    await system.apply('caTrust', (await system.preview('caTrust', false)).previewHash, ORIGIN);
    const undo = await system.preview('caTrust', true);
    expect(undo.steps).toEqual([
      { action: 'removeFile', path: debian.anchor, expectSha256: sha256(ca.rootPem), admin: true },
      { action: 'run', argv: debian.update, admin: true },
      ...NSS.map((db) => ({
        action: 'run',
        argv: ['/usr/bin/certutil', '-d', `sql:${db}`, '-D', '-n', NSS_NAME],
        admin: false,
      })),
    ]);
    expect(await system.undo('caTrust', undo.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
    expect(files.has(debian.anchor)).toBe(false);
    expect(calls.destroyed).toBe(1);
  });

  it('leaves out an NSS database that no longer lists the CA, so Undo never stops on it', async () => {
    const { system, trusted } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
    });
    await system.apply('caTrust', (await system.preview('caTrust', false)).previewHash, ORIGIN);
    trusted.delete(`nss:sql:${NSS[1]!}`);

    const undo = await system.preview('caTrust', true);
    expect(undo.steps.filter((step) => !step.admin)).toEqual([
      {
        action: 'run',
        argv: ['/usr/bin/certutil', '-d', `sql:${NSS[0]!}`, '-D', '-n', NSS_NAME],
        admin: false,
      },
    ]);
    expect(await system.undo('caTrust', undo.previewHash, ORIGIN)).toMatchObject({
      state: 'off',
      problem: null,
    });
  });

  it('records an anchor that already holds this CA’s root (a run cut short), so Undo removes it', async () => {
    const { system } = world({
      platform: 'linux',
      exists: debian.exists,
      files: { [debian.anchor]: ca.rootPem },
    });
    const preview = await system.preview('caTrust', false);
    expect(preview.steps).toEqual([
      {
        action: 'replaceFile',
        path: debian.anchor,
        content: ca.rootPem,
        expectSha256: sha256(ca.rootPem),
        admin: true,
      },
      { action: 'run', argv: debian.update, admin: true },
    ]);

    await system.apply('caTrust', preview.previewHash, ORIGIN);
    expect((await system.preview('caTrust', true)).steps[0]).toMatchObject({
      action: 'removeFile',
      path: debian.anchor,
    });
  });

  it('runs nothing as the user at Check until the script the user ran has written the anchor', async () => {
    const { system, calls, files } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
      pkexec: false,
    });
    const preview = await system.preview('caTrust', false);

    expect(await system.check('caTrust', preview.previewHash)).toMatchObject({ state: 'off' });
    expect(calls.user).toEqual([]);

    // The user ran the script with sudo.
    files.set(debian.anchor, ca.rootPem);
    expect(await system.check('caTrust', preview.previewHash)).toMatchObject({
      state: 'on',
      detail: { nss: 2 },
    });
    expect(calls.user).toHaveLength(1);
  });

  it('warns before Turn on when the CA’s key would be kept with the basic_text backend', async () => {
    const { system } = world({ platform: 'linux', exists: debian.exists, weakSecrets: true });
    expect((await system.list()).find((change) => change.kind === 'caTrust')).toMatchObject({
      available: true,
      state: 'off',
      problem: 'weakSecretBackend',
    });
  });

  it('renders the elevated script so it parses, checks the anchor’s hash before trusting it, and stays small', async () => {
    const { system } = world({ platform: 'linux', exists: debian.exists });
    const preview = await system.preview('caTrust', false);
    const admin: SystemStep[] = preview.steps.filter((step) => step.admin);
    const script = renderScript(admin, 'linux', trustPaths('linux'));
    expect(parses(script)).toBe(true);
    expect(script).toContain(Buffer.from(ca.rootPem).toString('base64'));
    expect(script).not.toContain('BEGIN CERTIFICATE');
    const check = script.indexOf(sha256(ca.rootPem));
    expect(check).toBeGreaterThan(-1);
    expect(check).toBeLessThan(script.indexOf("'update-ca-certificates'"));
    expect(Buffer.byteLength(script)).toBeLessThan(128 * 1024);
  });

  it('previews the script to run with sudo when there is no pkexec', async () => {
    const { system } = world({ platform: 'linux', exists: debian.exists, pkexec: false });
    const preview = await system.preview('caTrust', false);
    expect(preview.manual).toBe(true);
    expect(parses(preview.script ?? '')).toBe(true);
  });
});
