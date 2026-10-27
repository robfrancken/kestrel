import { brand } from '@suite/brand';
import { ProvisionCheckSchema, type ServerDraft } from '@suite/contracts';
import { describe, expect, it } from 'vitest';

import { stampHeader } from '#core/applets/deploy/changes/header';
import { PROVISION_PATHS } from '#core/applets/deploy/changes/areas/provision/module';
import { profileBody } from '#core/applets/deploy/changes/areas/provision/profile';
import { READ_HEADER } from '#core/applets/deploy/changes/read';
import { createProvisionCheck } from '#core/applets/deploy/provision/check';
import { LOGIN_KEYS_HEADER } from '#core/applets/deploy/provision/keys';
import { PROVISION_FACTS_HEADER } from '#core/applets/deploy/provision/facts';
import { PROBE_HEADER } from '#core/servers/probe';
import { createMemoryStore } from '#core/store/memory';
import { windowA } from '../../runtime/fakes';
import { fakeSession, freshHost, headers, type FakeHost } from './fake-server';
import { KEY, profile } from './fixtures';

// deploy.provision.check (deploy Phase 3 plan §3.1): read-only. The preconditions, the provisioning login's keys with
// their fingerprints, the profile the Server records, the facts the form shows, and a suggested profile that is
// always a valid one.

const exe = brand.executableName;
const draft: ServerDraft = {
  name: 'web-1',
  host: 'web-1.example.com',
  port: 22,
  user: 'root',
  auth: 'agent',
  keyPath: null,
  jumpHosts: [],
  environment: 'staging',
  color: null,
  secretPolicy: 'store',
};

function setup(host: FakeHost, patch: Partial<ServerDraft> = {}) {
  const store = createMemoryStore();
  const server = store.servers.insert({ ...draft, ...patch });
  const check = createProvisionCheck({
    store,
    projects: { get: () => Promise.reject(new Error('no projects')) },
    open: () => Promise.resolve(fakeSession(host)),
  });
  return { store, run: () => check(server.id, windowA) };
}

const rejection = (promise: Promise<unknown>) =>
  promise.then(
    () => {
      throw new Error('expected a rejection');
    },
    (error: unknown) => error,
  );

describe('deploy.provision.check', () => {
  it('reads a fresh Ubuntu 24.04 reached as root: all ready, a suggestion, nothing recorded', async () => {
    const host = freshHost({
      loginKeys: `# mine\n${KEY}\nfrom="10.0.0.0/8" ${KEY}\n${KEY.replace('you@laptop', 'old-name')}\n`,
    });
    const check = await setup(host).run();
    expect(ProvisionCheckSchema.parse(check)).toEqual(check);
    expect(check.preconditions.map((p) => [p.id, p.status, p.hint])).toEqual([
      ['os', 'ok', null],
      ['systemd', 'ok', null],
      ['apt', 'ok', null],
      ['privilege', 'ok', null],
      ['login', 'ok', null],
    ]);
    expect(check.loginKeys.map((k) => [k.offered, k.comment])).toEqual([
      [true, 'you@laptop'],
      [false, 'you@laptop'],
      [true, 'old-name'],
    ]);
    expect(check.profile).toBeNull();
    expect(check.suggested).toEqual({ ...profile, authorizedKeys: [KEY] });
    expect(check.facts).toEqual({
      memoryKb: 2_014_000,
      swapKb: 0,
      rootFs: 'ext4',
      timezone: 'Etc/UTC',
      ntp: true,
      sshPort: 22,
    });
    expect(check.warnings).toEqual([]);
    // Read-only: the probe, the profile file, the facts and the keys, nothing else.
    expect(headers(host)).toEqual([PROBE_HEADER, READ_HEADER, PROVISION_FACTS_HEADER, LOGIN_KEYS_HEADER]);
  });

  it('suggests no root login for a sudo login on 26.04, and the PHP the Server already has', async () => {
    const host = freshHost({
      os: 'ubuntu 26.04',
      pretty: 'Ubuntu 26.04 LTS',
      privilege: 'sudo',
      php: [
        ['8.2', 'active'],
        ['8.3', 'active'],
      ],
      cli: '8.2',
    });
    const check = await setup(host, { user: 'ubuntu' }).run();
    expect(check.preconditions.every((p) => p.status === 'ok')).toBe(true);
    expect(check.suggested).toMatchObject({
      rootLogin: 'no',
      php: ['8.2', '8.3'],
      cliDefault: '8.2',
      authorizedKeys: [],
    });
  });

  it('reads a server set up by hand: its recorded profile, its sudo deploy user and its Match blocks', async () => {
    const recorded = { ...profile, deployUser: 'app', swapMiB: 0 };
    const host = freshHost({
      files: new Map([
        [PROVISION_PATHS.profile, stampHeader(PROVISION_PATHS.profile, profileBody(recorded), null)],
      ]),
      users: new Map([
        ['root', { uid: 0, groups: 'root', nopasswd: false }],
        ['app', { uid: 1001, groups: 'app sudo', nopasswd: false }],
      ]),
      match: true,
    });
    const check = await setup(host).run();
    expect(check.profile).toEqual(recorded);
    expect(check.warnings).toEqual(['deployUserSudo', 'sshdMatchBlocks']);
    expect(host.scripts.find((s) => s.startsWith(PROVISION_FACTS_HEADER))).toContain("user 'app'");
  });

  it('warns deployUserSudo for a sudo group far down a long list (review of #330)', async () => {
    const groups = [...Array.from({ length: 80 }, (_, i) => `group${i}`), 'sudo'].join(' ');
    const host = freshHost({ users: new Map([['deploy', { uid: 1001, groups, nopasswd: false }]]) });
    expect((await setup(host).run()).warnings).toEqual(['deployUserSudo']);
  });

  it('reads a Server whose login isn’t a plain user name, without refusing', async () => {
    const check = await setup(freshHost({ privilege: 'sudo' }), { user: 'john.doe' }).run();
    expect(check.preconditions.every((p) => p.status === 'ok')).toBe(true);
  });

  it('warns deployUserSudo for a NOPASSWD rule too', async () => {
    const host = freshHost({
      users: new Map([['deploy', { uid: 1001, groups: 'deploy', nopasswd: true }]]),
    });
    expect((await setup(host).run()).warnings).toEqual(['deployUserSudo']);
  });

  it('says a profile file it can’t read is unreadable, and starts from the suggestion', async () => {
    for (const text of [
      stampHeader(PROVISION_PATHS.profile, '{"version":2}\n', null),
      stampHeader(PROVISION_PATHS.profile, 'not json\n', null),
      '{"version":1}\n', // no managed header
    ]) {
      const host = freshHost({ files: new Map([[PROVISION_PATHS.profile, text]]) });
      const check = await setup(host).run();
      expect(check.profile).toBeNull();
      expect(check.warnings).toEqual(['profileUnreadable']);
    }
  });

  it('fails the preconditions of an older or another system, no root, no systemd or apt, and a password login', async () => {
    const failed = async (host: FakeHost, patch: Partial<ServerDraft> = {}) =>
      (await setup(host, patch).run()).preconditions
        .filter((p) => p.status === 'fail')
        .map((p) => [p.id, p.hint]);
    expect(await failed(freshHost({ os: 'ubuntu 22.04', pretty: 'Ubuntu 22.04.4 LTS' }))).toEqual([
      ['os', 'Provisioning needs Ubuntu 24.04 or 26.04 LTS.'],
    ]);
    expect(await failed(freshHost({ os: 'debian 12', pretty: 'Debian GNU/Linux 12 (bookworm)' }))).toEqual([
      ['os', 'Provisioning needs Ubuntu 24.04 or 26.04 LTS.'],
    ]);
    const none = await failed(freshHost({ privilege: 'sudoPassword', systemd: false, apt: false }), {
      user: 'ubuntu',
    });
    expect(none.map(([id]) => id)).toEqual(['systemd', 'apt', 'privilege']);
    expect(none[2]![1]).toContain('ubuntu ALL=(ALL) NOPASSWD: ALL');
    expect(await failed(freshHost(), { auth: 'password' })).toEqual([
      ['login', 'Password login turns off. Log in with a key first.'],
    ]);
  });

  it('refuses a Server that isn’t saved', async () => {
    const host = freshHost();
    const { store } = setup(host);
    const check = createProvisionCheck({
      store,
      projects: { get: () => Promise.reject(new Error('no projects')) },
      open: () => Promise.resolve(fakeSession(host)),
    });
    expect(await rejection(check('srv_missing', windowA))).toMatchObject({ code: 'NOT_FOUND' });
    expect(host.scripts).toEqual([]);
  });

  it('names the recorded profile’s path under the executable name', () => {
    expect(PROVISION_PATHS.profile).toBe(`/etc/${exe}/provision.conf`);
  });
});
