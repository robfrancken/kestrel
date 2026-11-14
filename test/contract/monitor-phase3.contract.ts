import { expect } from 'vitest';

import { contract } from './_harness';
import { answerConfirms, eventWhere, monitorWindows, watchedId } from './_monitor';

// monitor.updates.plan/apply, monitor.reboot.*, monitor.restart.* (WP 16.19) and monitor.watcher.*, monitor.channels.*
// (WP 16.20) (monitor applet design §4.9, §4.10). Frozen by the monitor Phase 3 contract (2.61.0). The behaviour cases
// need the `monitor` scenario's watched servers, so they run on the mock (the core's are unit-tested with a fake
// engine: upkeep.test.ts); the first two run on both: the contract refuses bad input before any handler, and a plan
// needs a watched server and an apply a plan of its own area. On the mock, web-1's deploy login has sudo with a password, and its root record (saved
// in the `monitor` scenario) changes it; db-1 and staging-1 have no such login. Only web-1 has the monitor login.

const UPKEEP = { mockOnly: '16.19' } as const;
const WATCHER = { mockOnly: '16.20' } as const;
const SLOW = { ...UPKEEP, timeout: 15_000 } as const;

contract('monitor Phase 3', ({ test }) => {
  test('the contract refuses bad Phase 3 input before anything runs, on the core’s stubs too', async (ctx) => {
    const { core } = monitorWindows(ctx);
    const serverId = 'any-server';
    for (const call of [
      () => core.monitor.updates.plan({ serverId, packages: ['openssl;reboot'] }),
      () => core.monitor.updates.plan({ serverId, packages: [] }),
      () => core.monitor.restart.plan({ serverId, units: ['-rf.service'] }),
      () => core.monitor.restart.plan({ serverId, units: ['nginx'] }),
      () => core.monitor.updates.apply({ planId: 'p', hash: 'not-a-hash' }),
      () =>
        core.monitor.channels.setWebhook({ serverId, format: 'json', secret: 'http://hooks.example.com/x' }),
      () =>
        core.monitor.channels.setWebhook({
          serverId,
          format: 'json',
          secret: 'https://u:p@hooks.example.com/x',
        }),
      () => core.monitor.channels.setWebhook({ serverId, format: 'json', secret: 'https://10.0.0.5/x' }),
      () => core.monitor.channels.setEmail({ serverId, secret: 'Ops <ops@example.com>' }),
      () => core.monitor.watcher.plan({ serverId, channels: { webhook: true } as never }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });

  test('plans only for a watched server, and applies only a plan of its own', async (ctx) => {
    const { core } = monitorWindows(ctx);
    const serverId = 'srv_unwatched';
    for (const call of [
      () => core.monitor.updates.plan({ serverId, packages: 'security' }),
      () => core.monitor.reboot.plan({ serverId }),
      () => core.monitor.reboot.cancel({ serverId }),
      () => core.monitor.reboot.get({ serverId }),
      () => core.monitor.restart.plan({ serverId, units: ['nginx.service'] }),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const unknown = { planId: 'plan_unknown', hash: 'a'.repeat(64) };
    for (const call of [
      () => core.monitor.updates.apply(unknown),
      () => core.monitor.reboot.apply(unknown),
      () => core.monitor.restart.apply(unknown),
    ])
      await expect(call()).rejects.toMatchObject({ code: 'PREVIEW_REQUIRED', data: { reason: 'missing' } });
  });

  test(
    'updates: the security ones planned at exact versions, approved on their rung, then gone from the pending list',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const security = (await core.monitor.updates.get({ serverId })).pending.filter((u) => u.security);
      const plan = await core.monitor.updates.plan({ serverId, packages: 'security' });
      expect(plan.detail).toMatchObject({ area: 'updates' });
      const detail = plan.detail as Extract<typeof plan.detail, { area: 'updates' }>;
      expect(detail.packages.map((p) => `${p.name}=${p.to}`).sort()).toEqual(
        security.map((u) => `${u.name}=${u.to}`).sort(),
      );
      const install = plan.operations.find((op) => op.kind === 'command' && op.why === 'install');
      expect(install).toMatchObject({ sudo: true });
      expect((install as { argv: string[] }).argv).toEqual(
        expect.arrayContaining([
          '--only-upgrade',
          'Dpkg::Options::=--force-confold',
          ...detail.packages.map((p) => `${p.name}=${p.to}`),
        ]),
      );
      expect(plan.warnings).toContain('packagesStay');

      await expect(
        core.monitor.updates.apply({ planId: plan.planId, hash: 'b'.repeat(64) }),
      ).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'mismatch' },
      });
      const off = answerConfirms(core);
      try {
        const { jobId } = await core.monitor.updates.apply({ planId: plan.planId, hash: plan.hash });
        expect(jobId.length).toBeGreaterThan(0);
      } finally {
        off();
      }
      expect((await core.monitor.updates.get({ serverId })).pending.some((u) => u.security)).toBe(false);
      // Each plan applies once.
      await expect(
        core.monitor.updates.apply({ planId: plan.planId, hash: plan.hash }),
      ).rejects.toMatchObject({
        code: 'PREVIEW_REQUIRED',
        data: { reason: 'missing' },
      });
    },
    UPKEEP,
  );

  test(
    'refuses a server with no login that can change it, and a selection with nothing pending',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      await expect(
        core.monitor.updates.plan({ serverId: await watchedId(core, 'db-1'), packages: 'all' }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sudoRequired' } });
      await expect(
        core.monitor.updates.plan({ serverId: await watchedId(core, 'web-1'), packages: ['not-pending'] }),
      ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'noUpdates' } });
    },
    UPKEEP,
  );

  test(
    'a reboot a minute ahead, waited for and checked; one waiting can be cancelled',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const plan = await core.monitor.reboot.plan({ serverId });
      expect(plan.detail).toMatchObject({ area: 'reboot', kernel: '6.8.0-49-generic' });
      expect(plan.warnings).toContain('rebootOneAtATime');
      expect(plan.operations).toHaveLength(1);
      expect(plan.operations[0]).toMatchObject({ kind: 'command', sudo: true });
      expect((plan.operations[0] as { argv: string[] }).argv.slice(0, 3)).toEqual(['shutdown', '-r', '+1']);
      expect(await core.monitor.reboot.get({ serverId })).toBeNull();
      const done = eventWhere(core, 'monitor.reboot.changed', (p) => p.reboot.state === 'done', 6000);
      const off = answerConfirms(core);
      try {
        await core.monitor.reboot.apply({ planId: plan.planId, hash: plan.hash });
      } finally {
        off();
      }
      expect((await done).reboot).toMatchObject({ serverId, kernel: '6.8.0-49-generic', servicesDown: [] });
      expect((await core.monitor.updates.get({ serverId })).kernel).toMatchObject({
        running: '6.8.0-49-generic',
        rebootRequired: false,
      });
      await expect(core.monitor.reboot.cancel({ serverId })).rejects.toMatchObject({
        data: { reason: 'noRebootScheduled' },
      });

      const again = await core.monitor.reboot.plan({ serverId });
      const cancelled = eventWhere(core, 'monitor.reboot.changed', (p) => p.reboot.state === 'cancelled');
      const offAgain = answerConfirms(core);
      try {
        await core.monitor.reboot.apply({ planId: again.planId, hash: again.hash });
      } finally {
        offAgain();
      }
      await core.monitor.reboot.cancel({ serverId });
      expect((await cancelled).reboot.state).toBe('cancelled');
    },
    SLOW,
  );

  test(
    'restarts what needrestart lists, and nothing else',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      const plan = await core.monitor.restart.plan({ serverId, units: ['nginx.service'] });
      expect(plan.operations).toEqual([
        { kind: 'command', argv: ['systemctl', 'restart', 'nginx.service'], sudo: true, why: 'restart' },
      ]);
      await expect(
        core.monitor.restart.plan({ serverId, units: ['redis-server.service'] }),
      ).rejects.toMatchObject({
        data: { reason: 'unitNotRestartable' },
      });
    },
    UPKEEP,
  );

  test(
    'the watcher: its channels set write-only, then planned, installed and removed as change sets',
    async (ctx) => {
      const { core } = monitorWindows(ctx);
      const serverId = await watchedId(core, 'web-1');
      expect(await core.monitor.watcher.get({ serverId })).toMatchObject({
        installed: false,
        access: true,
        channels: { webhook: { set: false }, email: { set: false } },
      });
      await expect(
        core.monitor.watcher.plan({ serverId, channels: { webhook: true, email: false } }),
      ).rejects.toMatchObject({ data: { reason: 'channelMissing' } });
      const url = 'https://hooks.slack.com/services/T0/B0/secret-token';
      await core.monitor.channels.setWebhook({ serverId, format: 'slack', secret: url });
      const view = await core.monitor.watcher.get({ serverId });
      expect(view.channels.webhook).toEqual({ set: true, host: 'hooks.slack.com', format: 'slack' });
      expect(JSON.stringify(view)).not.toContain('secret-token');

      const plan = await core.monitor.watcher.plan({ serverId, channels: { webhook: true, email: false } });
      expect(plan.detail).toEqual({ area: 'monitorWatcher', action: 'install' });
      expect(JSON.stringify(plan)).not.toContain('secret-token');
      expect(plan.serverReaches).toEqual(['hooks.slack.com']);
      const off = answerConfirms(core);
      try {
        await core.monitor.watcher.apply({ planId: plan.planId, hash: plan.hash });
        expect((await core.monitor.watcher.get({ serverId })).config?.channels).toEqual({
          webhook: 'slack',
          email: false,
        });
        const removal = await core.monitor.watcher.remove({ serverId });
        expect(removal.detail).toEqual({ area: 'monitorWatcher', action: 'remove' });
        await core.monitor.watcher.apply({ planId: removal.planId, hash: removal.hash });
      } finally {
        off();
      }
      expect((await core.monitor.watcher.get({ serverId })).installed).toBe(false);
      await core.monitor.channels.clear({ serverId, channel: 'webhook' });
      expect((await core.monitor.watcher.get({ serverId })).channels.webhook.set).toBe(false);

      await expect(
        core.monitor.watcher.plan({
          serverId: await watchedId(core, 'staging-1'),
          channels: { webhook: false, email: false },
        }),
      ).rejects.toMatchObject({ data: { reason: 'watcherNeedsAccess' } });
    },
    WATCHER,
  );
});
