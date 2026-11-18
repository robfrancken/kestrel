import { brand } from '@suite/brand';
import type { MonitorAccessChangeRequest, ServerOperation } from '@suite/contracts';
import { afterEach, describe, expect, it } from 'vitest';

import { hostOf } from '#mock-core/applets/deploy/areas-provision';
import { serverRecord } from '#mock-core/applets/deploy/machine';
import { SAVED_SERVER_IDS } from '#mock-core/testing';
import { setup } from '../helpers';
import { confirmAll, finished } from './helpers';

// The `monitorAccess` area in the mock (monitor applet design §4.2, §4.8, MON-29; 2.60.0): the key-only monitor login
// in adm and systemd-journal, one sudoers line for the read helper, the helper and its sources, as change sets on the
// deploy scenario's fresh-1; on through the provisioning profile, and taken away again by `remove`.

const exe = brand.executableName;
const FRESH = SAVED_SERVER_IDS.fresh1;
const USER = `${exe}-monitor`;
const SUDOERS = `/etc/sudoers.d/${exe}-monitor`;
const HELPER = `/usr/local/lib/${exe}/monitor-read`;
const SOURCES = `/etc/${exe}/monitor-sources.conf`;
const KEYS = `/etc/ssh/${exe}-keys/${USER}`;
const AUTH = { id: '/var/log/auth.log', path: '/var/log/auth.log' };

let teardown: (() => void) | null = null;
afterEach(() => teardown?.());

function open() {
  const opened = setup({ scenario: 'deploy' });
  teardown = opened.close;
  return opened;
}

const argvs = (operations: readonly ServerOperation[]) =>
  operations.flatMap((op) => (op.kind === 'command' ? [op.argv] : []));
const files = (operations: readonly ServerOperation[]) =>
  operations.flatMap((op) =>
    op.kind === 'file' ? [[op.path, op.mode, op.after === null ? 'removed' : 'written']] : [],
  );

describe('the monitor login', () => {
  it('installs it in the read groups, with one sudoers line checked by visudo, at the provision rung', async () => {
    const { core } = open();
    const { suggested } = await core.deploy.provision.check({ serverId: FRESH });
    const request: MonitorAccessChangeRequest = {
      area: 'monitorAccess',
      action: 'install',
      keys: suggested.authorizedKeys,
      sources: [AUTH],
    };
    const changes = await core.deploy.changes.plan({ serverId: FRESH, request });
    expect(changes).toMatchObject({ riskClass: 'provision', rung: { rung: 'confirm' } });
    expect(argvs(changes.operations)).toEqual([
      [
        'useradd',
        '--system',
        '--create-home',
        '--home-dir',
        `/var/lib/${USER}`,
        '--shell',
        '/bin/bash',
        '--',
        USER,
      ],
      ['usermod', '--append', '--groups', 'adm,systemd-journal', '--', USER],
      ['visudo', '-cf', SUDOERS],
    ]);
    expect(files(changes.operations)).toEqual([
      [KEYS, '0644', 'written'],
      [HELPER, '0755', 'written'],
      [SOURCES, '0644', 'written'],
      [SUDOERS, '0440', 'written'],
    ]);
    // One line for the helper alone: no wildcard, no other command.
    const sudoers = changes.operations.find((op) => op.kind === 'file' && op.path === SUDOERS);
    const lines = (sudoers?.kind === 'file' ? (sudoers.after ?? '') : '').split('\n').filter(Boolean);
    expect(lines.slice(1)).toEqual([`${USER} ALL=(root) NOPASSWD: ${HELPER}`]);
  });

  it('turns on through the profile, updates its sources alone, then removes everything it made', async () => {
    const { core } = open();
    const { off } = confirmAll(core);
    const { suggested } = await core.deploy.provision.check({ serverId: FRESH });
    const plan = await core.deploy.provision.plan({
      serverId: FRESH,
      profile: { ...suggested, monitorAccess: true },
    });
    const module = plan.modules.find((m) => m.id === 'monitorAccess');
    expect(module?.state).toBe('apply');
    expect(module?.changeSets.map((c) => c.request)).toEqual([
      { area: 'monitorAccess', action: 'install', keys: suggested.authorizedKeys, sources: [] },
    ]);

    const run = async (request: MonitorAccessChangeRequest) => {
      const changes = await core.deploy.changes.plan({ serverId: FRESH, request });
      const { jobId } = await core.deploy.changes.apply({
        changeSetId: changes.changeSetId,
        hash: changes.hash,
      });
      await finished(core, jobId);
      return changes;
    };
    await run({ area: 'monitorAccess', action: 'install', keys: suggested.authorizedKeys, sources: [] });
    const state = await core.deploy.servers.state({ serverId: FRESH });
    expect(state.files.filter((f) => f.area === 'monitorAccess').map((f) => f.path)).toEqual(
      expect.arrayContaining([SUDOERS, HELPER, SOURCES]),
    );
    const again = await core.deploy.provision.plan({
      serverId: FRESH,
      profile: { ...suggested, monitorAccess: true },
    });
    expect(again.modules.find((m) => m.id === 'monitorAccess')?.state).toBe('done');

    const update = await run({ area: 'monitorAccess', action: 'apply', sources: [AUTH] });
    expect(files(update.operations)).toEqual([[SOURCES, '0644', 'written']]);
    expect(argvs(update.operations)).toEqual([]);

    const removed = await run({ area: 'monitorAccess', action: 'remove' });
    // The sudoers line goes first, so root's reads end before anything else does.
    expect(files(removed.operations).map(([path, , what]) => [path, what])).toEqual(
      [SUDOERS, HELPER, SOURCES, KEYS].map((path) => [path, 'removed']),
    );
    expect(argvs(removed.operations)).toEqual([['userdel', '--remove', '--', USER]]);
    off();
  });

  it('refuses an update or a removal before an install, and a user of that name it didn’t make', async () => {
    const { core, mock } = open();
    const changes: MonitorAccessChangeRequest[] = [
      { area: 'monitorAccess', action: 'apply', sources: [] },
      { area: 'monitorAccess', action: 'remove' },
    ];
    for (const request of changes)
      await expect(core.deploy.changes.plan({ serverId: FRESH, request })).rejects.toMatchObject({
        code: 'INVALID_INPUT',
        data: { reason: 'notManaged' },
      });
    hostOf(mock.state, serverRecord(mock.state, FRESH)).users.set(USER, { uid: 1001, sudo: false });
    const { suggested } = await core.deploy.provision.check({ serverId: FRESH });
    await expect(
      core.deploy.changes.plan({
        serverId: FRESH,
        request: { area: 'monitorAccess', action: 'install', keys: suggested.authorizedKeys, sources: [] },
      }),
    ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'monitorUserExists' } });
  });
});
