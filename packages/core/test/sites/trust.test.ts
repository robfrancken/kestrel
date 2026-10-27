import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { brand } from '@suite/brand';
import type { SystemStep } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { renderScript } from '#core/applets/sites/system/elevate';
import { nssDatabases } from '#core/applets/sites/system/service';
import { nssName, trustPaths } from '#core/applets/sites/system/trust';
import { runUserSteps } from '#core/applets/sites/system/user';
import { windowsSystemProgram } from '#core/util/which';
import { ORIGIN, realCa, systemWorld, type WorldOptions } from './system-world';

// The local CA's trust (sites Phase 3 plan §3.2.3, WP 13.16d): the user's login keychain on macOS and current-user root
// store on Windows, with no admin and the OS's own prompt; on Linux the system store behind one elevated script, then
// each NSS database as the user. The root travels inside the script; Undo works from the recorded fingerprint, serial
// and SHA-1, and destroys the CA's key. Nothing here runs elevated, or touches the real system.

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const parses = (script: string) => spawnSync('bash', ['-n'], { input: script }).status === 0;
const exe = brand.executableName;
const ca = realCa();
const NSS_NAME = nssName(ca.fingerprint);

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
        argv: ['/usr/bin/security', 'add-trusted-cert', '-r', 'trustRoot', '-p', 'ssl', '-k', KEYCHAIN, PEM],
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

    // -t clears its trust settings too: one command, no copy of the root.
    expect(undo.steps).toEqual([
      {
        action: 'run',
        argv: ['/usr/bin/security', 'delete-certificate', '-t', '-Z', ca.sha1, KEYCHAIN],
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
        argv: ['/usr/bin/security', 'delete-certificate', '-t', '-Z', ca.sha1, KEYCHAIN],
        admin: false,
      },
    ]);
  });

  it('never changes trust at Check: only a change run by hand is checked (security review of #348)', async () => {
    const { system, calls, store } = world({ platform: 'darwin' });
    const turnOn = await system.preview('caTrust', false);
    await expect(system.check('caTrust', turnOn.previewHash, ORIGIN)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      data: { reason: 'notManual' },
    });
    expect(calls.user).toEqual([]);

    await system.apply('caTrust', turnOn.previewHash, ORIGIN);
    const undo = await system.preview('caTrust', true);
    await expect(system.check('caTrust', undo.previewHash, ORIGIN)).rejects.toMatchObject({
      data: { reason: 'notManual' },
    });
    expect(calls.user).toHaveLength(1);
    expect(calls.destroyed).toBe(0);
    expect(store.siteSystemChanges.get('caTrust')).not.toBeNull();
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

describe('Undo after the certificate was removed by hand', () => {
  it.each(['darwin', 'win32'] as const)(
    '%s: plans no removal, so Undo still ends and destroys the CA',
    async (platform) => {
      const { system, trusted, calls, store } = world({ platform });
      await system.apply('caTrust', (await system.preview('caTrust', false)).previewHash, ORIGIN);
      trusted.clear();

      const undo = await system.preview('caTrust', true);
      expect(undo.steps).toEqual([]);
      expect(await system.undo('caTrust', undo.previewHash, ORIGIN)).toMatchObject({
        state: 'off',
        problem: null,
      });
      expect(store.siteSystemChanges.get('caTrust')).toBeNull();
      expect(calls.destroyed).toBe(1);
    },
  );
});

describe('Windows: the current user’s root store', () => {
  const CERTUTIL = windowsSystemProgram('certutil.exe');
  const PEM = path.win32.join('C:\\Users\\ana\\AppData\\Roaming\\suite', 'sites', `ca-${ca.fingerprint}.pem`);

  it('adds the root with certutil -user, and removes it by the recorded SHA-1', async () => {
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
      { action: 'run', argv: [CERTUTIL, '-user', '-delstore', 'Root', ca.sha1], admin: false },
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
    trusted.delete(`nss:sql:${NSS[1]!}:${NSS_NAME}`);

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

    expect(await system.check('caTrust', preview.previewHash, ORIGIN)).toMatchObject({ state: 'off' });
    expect(calls.user).toEqual([]);

    // The user ran the script with sudo.
    files.set(debian.anchor, ca.rootPem);
    expect(await system.check('caTrust', preview.previewHash, ORIGIN)).toMatchObject({
      state: 'on',
      detail: { nss: 2 },
    });
    expect(calls.user).toHaveLength(1);
  });

  it('records what reads back when a later step fails, so the row shows it and Undo removes it (#348)', async () => {
    const { system, elevation, store } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
    });
    // A root-owned cert9.db (from sudo firefox): certutil fails as the user, after the system store took the root.
    elevation.userOutcome = 'failed';

    const change = await system.apply(
      'caTrust',
      (await system.preview('caTrust', false)).previewHash,
      ORIGIN,
    );

    expect(change).toMatchObject({ state: 'on', problem: 'elevationFailed' });
    expect(store.siteSystemChanges.get('caTrust')?.steps).toEqual([
      expect.objectContaining({ action: 'writeFile', path: debian.anchor, sha256: sha256(ca.rootPem) }),
    ]);
    expect((await system.preview('caTrust', true)).steps[0]).toEqual({
      action: 'removeFile',
      path: debian.anchor,
      expectSha256: sha256(ca.rootPem),
      admin: true,
    });
  });

  it('asks the provision approval at Check before running the user’s own steps (#348)', async () => {
    const { system, calls, files } = world({
      platform: 'linux',
      exists: [...debian.exists, '/usr/bin/certutil'],
      nss: NSS,
      pkexec: false,
    });
    const preview = await system.preview('caTrust', false);
    files.set(debian.anchor, ca.rootPem);

    expect(await system.check('caTrust', preview.previewHash, ORIGIN)).toMatchObject({ state: 'on' });
    expect(calls.approve).toEqual([
      expect.objectContaining({
        riskClass: 'provision',
        target: 'caTrust',
        previewHash: preview.previewHash,
        atLeast: 'confirm',
      }),
    ]);
  });

  it('names the CA in NSS with its fingerprint, so two CAs never share a nickname', () => {
    expect(NSS_NAME).toBe(`${brand.name} sites CA ${ca.fingerprint.slice(0, 16)}`);
  });

  it('finds NSS databases in Firefox’s profiles (snap and Flatpak too) and Chromium’s, snap included', async () => {
    const home = await mkdtemp(path.join(tmpdir(), 'suite-nss-'));
    const dbs = [
      '.pki/nssdb',
      '.mozilla/firefox/a1.default-release',
      'snap/firefox/common/.mozilla/firefox/b2.default',
      '.var/app/org.mozilla.firefox/.mozilla/firefox/c3.default',
      'snap/chromium/current/.pki/nssdb',
    ].map((dir) => path.join(home, dir));
    try {
      for (const db of dbs) {
        await mkdir(db, { recursive: true });
        await writeFile(path.join(db, 'cert9.db'), '');
      }
      await mkdir(path.join(home, '.mozilla/firefox/empty'), { recursive: true });
      expect((await nssDatabases(home)).sort()).toEqual([...dbs].sort());
    } finally {
      await rm(home, { recursive: true, force: true });
    }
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

describe('the user’s own steps', () => {
  const steps: SystemStep[] = [
    { action: 'run', argv: ['certutil.exe', '-user', '-addstore', 'Root', 'x'], admin: false },
  ];
  const deps = (code: number, stderr: string) => ({
    platform: 'win32' as const,
    dataDir: 'C:\\Users\\ana\\AppData\\Roaming\\suite',
    run: () => Promise.resolve({ code, stderr }),
    write: () => Promise.resolve(),
    read: () => Promise.resolve(null),
    remove: () => Promise.resolve(),
  });

  it('tells Windows’ cancel by certutil’s exit code (0x800704c7), not by its text', async () => {
    expect(await runUserSteps(steps, deps(0x800704c7, ''))).toBe('cancelled');
    expect(await runUserSteps(steps, deps(0x800704c7 | 0, ''))).toBe('cancelled');
    expect(await runUserSteps(steps, deps(1, 'ERROR_CANCELLED'))).toBe('failed');
  });
});
