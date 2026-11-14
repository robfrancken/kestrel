import { existsSync } from 'node:fs';
import path from 'node:path';

import { test as base, expect, reloadApp } from '../fixtures/app';
import { pagesFor } from '../pages';
import {
  APP_LOG,
  EXCEPTION,
  exceptionGroup,
  firstCheckDone,
  MonitorLab,
  NGINX_ACCESS_LOG,
  quickCycle,
  READ_ONLY_LOGIN,
  saveLab,
  sourcesRead,
  TEST_SECRET,
} from '../seed/monitor';
import { recordClipboard } from './helpers';

// The monitor applet's e2e scenarios (monitor applet design §6, WP 16.8), against the test environment's server-lab
// (Ubuntu 24.04 with nginx, PHP-FPM and Supervisor; test/env/README.md): watching it, with the first check filling every
// tab; the monitor app's exception, grouped and masked; the pending security update from the local apt repository;
// suite-ro's access gap and its fix; an alert opened from its notification; and Stop watching with the local data
// deleted. A window showing the server checks it every 15 s; Check now reads at once. The tests write to the monitor
// app's log, so they run one after another (the spec's tests share a worker). Stopping PHP-FPM ("service down") would
// break the deploy specs that share server-lab: the VM tests cover it (packages/core/test/vm/monitor.vm.test.ts).

const test = base.extend<{ lab: MonitorLab }>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires the destructuring pattern.
  lab: async ({}, use) => {
    const lab = await MonitorLab.connect();
    try {
      await use(lab);
    } finally {
      await lab.dispose();
    }
  },
});

test.describe('watching server-lab', () => {
  test.use({ requires: ['server-lab'] });
  test.describe.configure({ timeout: 300_000 });

  test(
    'the first check fills Health, Services, Logs, Errors and Updates, and the overview shows its state',
    { tag: ['@MON-1', '@MON-2', '@MON-5', '@MON-6', '@MON-7'] },
    async ({ page, core, pick, lab }) => {
      // A 500 for the access log, and a RuntimeException in the app's log, before the first check reads them.
      expect(await lab.request('/fail')).toBe(500);
      const serverId = await saveLab(core, pick);
      await quickCycle(core);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await expect(monitor.watchButton(serverId)).toBeVisible();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);

      for (const tile of ['cpu.busy', 'mem.used', 'disk.used', 'load.1'])
        await expect(monitor.healthTile(tile)).toBeVisible();

      await monitor.tab('services');
      await expect(monitor.serviceRow('nginx.service')).toBeVisible();
      await expect(monitor.servicesStartingWith('php').first()).toBeVisible();

      // nginx's logs are root:adm: the test user reads them through its passwordless sudo.
      await monitor.tab('logs');
      await expect(monitor.logSource(NGINX_ACCESS_LOG)).toHaveAttribute('aria-checked', 'true');
      await expect(monitor.logSourceBlocked(NGINX_ACCESS_LOG)).toHaveCount(0);
      await expect(monitor.logSource(APP_LOG)).toHaveAttribute('aria-checked', 'true');
      await monitor.searchLogs('GET /fail');
      await expect(monitor.logEntry(0)).toContainText('/fail');

      await monitor.tab('errors');
      await expect(monitor.tabCount('errors')).toBeVisible();

      await monitor.tab('updates');
      await expect(monitor.securityUpdates).toBeVisible();

      await monitor.backToOverview();
      await expect(monitor.serverRow(serverId)).toBeVisible();
      await expect(monitor.serverState(serverId)).toHaveAttribute('data-state', /^(ok|attention|problem)$/);
    },
  );

  test(
    'the monitor app’s exception arrives masked and grouped, and Resolve then a recurrence marks it regressed',
    { tag: ['@MON-8', '@MON-9', '@MON-10', '@MON-11', '@MON-12'] },
    async ({ page, core, pick, lab }) => {
      await lab.emptyAppLog();
      const serverId = await saveLab(core, pick);
      await quickCycle(core);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);
      await sourcesRead(core, serverId);

      // Three requests fail the same way: one group, seen three times, read incrementally from where the last read
      // ended.
      await lab.writeException(3);
      await monitor.checkNow();
      const group = await exceptionGroup(core, serverId);
      await monitor.tab('errors');
      await expect(monitor.errorCount(group.groupId)).toHaveText('3', { timeout: 60_000 });
      await monitor.openErrorGroup(group.groupId);
      await expect(monitor.errorSample).toContainText(EXCEPTION);
      await expect(monitor.errorSample).toContainText('****');
      await expect(monitor.errorSample).not.toContainText(TEST_SECRET);

      // The log line itself is stored masked too, and search finds it.
      await monitor.tab('logs');
      await monitor.searchLogs(EXCEPTION);
      await expect(monitor.logEntry(0)).toContainText('****');
      await expect(monitor.logEntry(0)).not.toContainText(TEST_SECRET);

      await monitor.tab('errors');
      await monitor.openErrorGroup(group.groupId);
      await monitor.resolveErrorGroup();
      await lab.writeException(1);
      await monitor.checkNow();
      await expect(monitor.errorBadge(group.groupId)).toHaveAttribute('data-badge', 'regressed', {
        timeout: 60_000,
      });
      await expect(monitor.errorCount(group.groupId)).toHaveText('4', { timeout: 60_000 });
    },
  );

  test(
    'Updates lists the pending suite-dummy security update, and Copy command copies the line it shows',
    { tag: ['@MON-13'] },
    async ({ page, core, pick }) => {
      const serverId = await saveLab(core, pick);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);
      await monitor.tab('updates');
      await expect(monitor.securityUpdates.getByTestId('monitor.updates.row.suite-dummy')).toBeVisible();
      await expect(monitor.updateRow('suite-dummy')).toContainText('1.1');
      await expect(monitor.updateCommand).toContainText('suite-dummy');
      const copied = await recordClipboard(page);
      await monitor.copyUpdateCommand();
      const command = (await monitor.updateCommand.textContent())?.trim() ?? '';
      await expect.poll(async () => (await copied()).at(-1)).toBe(command);
    },
  );

  test(
    'watched as suite-ro, nginx’s logs show the adm gap with its fix, and Check now reads them once it is applied',
    { tag: ['@MON-7', '@MON-18'] },
    async ({ page, core, pick, lab }) => {
      // As the test environment has it, even after an earlier run that stopped half-way.
      await lab.revokeAdm();
      const serverId = await saveLab(core, pick, READ_ONLY_LOGIN);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);
      await monitor.tab('logs');
      await expect(monitor.logSourceBlocked(NGINX_ACCESS_LOG)).toBeVisible();
      await expect(monitor.logSource(NGINX_ACCESS_LOG)).toBeDisabled();
      const copied = await recordClipboard(page);
      await monitor.copyFix(NGINX_ACCESS_LOG);
      await expect.poll(async () => (await copied()).at(-1)).toBe(`sudo usermod -aG adm ${READ_ONLY_LOGIN}`);

      try {
        await lab.grantAdm();
        // Check now opens a new session, so the group the login was just given applies.
        await monitor.checkNow();
        await expect(monitor.logSourceBlocked(NGINX_ACCESS_LOG)).toHaveCount(0, { timeout: 60_000 });
        await expect(monitor.logSource(NGINX_ACCESS_LOG)).toHaveAttribute('aria-checked', 'true');
      } finally {
        await lab.revokeAdm();
      }
    },
  );

  test(
    'a new error group’s alert is notified, and the notification opens the alert’s page',
    { tag: ['@MON-16'] },
    async ({ page, core, pick, lab }) => {
      await lab.emptyAppLog();
      const serverId = await saveLab(core, pick);
      await quickCycle(core);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);
      await sourcesRead(core, serverId);

      // Seen after the first check (whose alerts are summed up in one quiet notification) and after every backfill.
      await lab.writeException(1);
      await monitor.checkNow();
      const alertLinked = async () =>
        (await core.notifications.list()).find(
          (notification) => notification.applet === 'monitor' && notification.link?.includes('/openAlert?'),
        );
      await expect.poll(async () => (await alertLinked()) !== undefined, { timeout: 120_000 }).toBe(true);
      const notification = (await alertLinked())!;
      const { alerts } = await core.monitor.alerts.list({ serverId });
      const alert = alerts.find((a) => a.ruleId === 'newErrorGroup');
      expect(alert?.title).toBe(notification.title);

      await monitor.backToOverview();
      await monitor.openNotification(notification.id);
      await expect(monitor.alertPage).toBeVisible();
      await expect(monitor.alertPage).toContainText(alert!.title);
    },
  );

  test(
    'Stop watching, with the local data deleted, ends the checks and removes the server’s folder',
    { tag: ['@MON-2'] },
    async ({ page, core, pick, dataDir }) => {
      const serverId = await saveLab(core, pick);
      await reloadApp(page);
      const { monitor } = pagesFor(page);
      await monitor.show();
      await monitor.watch(serverId);
      await firstCheckDone(core, serverId);
      const folder = path.join(dataDir, 'monitor', serverId);
      expect(existsSync(folder)).toBe(true);

      await monitor.stopWatching({ deleteData: true });
      await expect(monitor.serverRow(serverId)).toHaveCount(0);
      await expect(monitor.watchButton(serverId)).toBeVisible();
      expect((await core.monitor.servers.list({})).watched.map((server) => server.serverId)).not.toContain(
        serverId,
      );
      expect((await core.monitor.alerts.list({})).alerts.filter((a) => a.serverId === serverId)).toEqual([]);
      expect(existsSync(folder)).toBe(false);
    },
  );
});
