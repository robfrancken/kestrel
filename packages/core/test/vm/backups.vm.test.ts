import { randomBytes } from 'node:crypto';

import { brand } from '@suite/brand';
import type { DeployProjectSection, ServerBackup } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  asRoot,
  ENVIRONMENT,
  eventually,
  provisioned,
  sql,
  STATE,
  vmCore,
  vms,
  type Provisioned,
  type Vm,
  type VmCore,
} from './vm';

// Backup timers on real Ubuntu 24.04 and 26.04 VMs (deploy Phase 4 plan §6 PR 12, DEPLOY-41; test/vm/README.md): what
// only systemd and a real database engine can show. Run through `pnpm test:vm` only, after provision.vm.test.ts (or on
// VMs `provisioned` sets up first). Each VM, in order, each step building on the one before:
//
// 1. A backup installed through the change-set engine: root's files and folder, the timer enabled, no credential.
// 2. Run now three times (`systemctl start --no-block`, so the job ends before the dump) with keep 2: two dumps, the
//    newest kept, each root's 0600 and a whole gzip with the table in it.
// 3. WP 15.28: a restore of the newest dump, with the app of the Project environment it names in maintenance mode while it
//    runs: the order added since the dump goes, the database as it was is kept under `before-restore`, and restoring
//    that dump brings the order back.
// 4. A plain remove: the timer and its files go, the dumps stay.
// 5. The purge after it (review of #403): the folder alone, at the destructive rung.
// 6. The admin login moved to a password, kept in /root/.my.cnf: the plan refuses `backupNeedsSocketAuth`, since the
//    timer's unit (ProtectHome=yes) can't read root's home.

const exe = brand.executableName;
const MINUTE = 60_000;
const SLUG = 'vmshop';
const DATABASE = 'vmshop';
const UNIT = `${exe}-backup-${SLUG}`;
const FILES = {
  script: `/usr/local/lib/${exe}/backup-${SLUG}.sh`,
  service: `/etc/systemd/system/${UNIT}.service`,
  timer: `/etc/systemd/system/${UNIT}.timer`,
};
const FOLDER = `/var/backups/${exe}/${SLUG}`;
/** The app a restore takes down: a release as a deploy leaves it, whose artisan notes each command it is given. */
const APP = '/var/www/vmrestore';
const section = (php: string): DeployProjectSection => ({
  recipe: {
    strategy: 'releases',
    repository: '/srv/git/app.git',
    php,
    keepReleases: 5,
    shared: [],
    build: [],
    migrate: null,
    beforeSwitch: [],
    afterSwitch: [],
    healthCheck: null,
    timeoutMinutes: 30,
    steps: [],
  },
  environments: { [ENVIRONMENT.key]: { path: APP, branch: 'main' } },
});

describe.skipIf(STATE === '')('backup timers on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    let lab: VmCore;
    let serverId = '';
    let found: Provisioned;
    beforeAll(async () => {
      lab = vmCore();
      serverId = await lab.server(vm());
      found = await provisioned(lab, vm(), serverId);
      await asRoot(
        vm(),
        sql(
          found,
          `create database if not exists ${DATABASE}; create table if not exists ${DATABASE}.orders (id int primary key); ` +
            `insert ignore into ${DATABASE}.orders values (1)`,
        ),
      );
    }, 45 * MINUTE);
    afterAll(() => lab?.close());

    const listed = async (): Promise<ServerBackup | undefined> =>
      (await lab.client.deploy.backups.list({ serverId })).backups.find((backup) => backup.slug === SLUG);

    it('installs a backup timer through the engine: root’s files, the timer on, and no credential', async () => {
      const { changeSet, job } = await lab.change(serverId, {
        area: 'backup',
        action: 'install',
        slug: SLUG,
        engine: found.database,
        database: DATABASE,
        schedule: 'daily at 03:30',
        keep: 2,
      });
      expect(changeSet.riskClass).toBe('write');
      expect(job).toMatchObject({ state: 'succeeded', reverted: false });
      expect(
        await asRoot(
          vm(),
          `stat -c '%n %U:%G %a' -- ${FILES.script} ${FILES.service} ${FILES.timer} ${FOLDER}`,
        ),
      ).toBe(
        [
          `${FILES.script} root:root 755`,
          `${FILES.service} root:root 644`,
          `${FILES.timer} root:root 644`,
          `${FOLDER} root:root 700`,
          '',
        ].join('\n'),
      );
      expect(
        await asRoot(vm(), `systemctl is-enabled ${UNIT}.timer; systemctl is-active ${UNIT}.timer`),
      ).toBe('enabled\nactive\n');
      // The units and the script name the database, the folder and the schedule, and nothing to log in with.
      expect(
        await asRoot(
          vm(),
          `grep -il -e 'password=' -e '--password' -e 'PGPASSWORD' -- ${FILES.script} ${FILES.service} ${FILES.timer} || true`,
        ),
      ).toBe('');
      expect(await listed()).toMatchObject({
        engine: found.database,
        database: DATABASE,
        schedule: 'daily at 03:30',
        keep: 2,
        dumps: [],
      });
      expect((await listed())?.nextRunAt).not.toBeNull();
    });

    it('runs now without holding the job, and keeps the newest two dumps', async () => {
      let newest = '';
      for (let run = 1; run <= 3; run++) {
        const { changeSet, job } = await lab.change(serverId, {
          area: 'backup',
          action: 'start',
          slug: SLUG,
        });
        expect(changeSet.operations).toEqual([
          expect.objectContaining({
            kind: 'command',
            argv: ['systemctl', 'start', '--no-block', `${UNIT}.service`],
          }),
        ]);
        expect(job.state).toBe('succeeded');
        // The job ended at the start; the service and the listing say when the dump, and the retention after it,
        // did. Dumps are named to the second.
        const before = newest;
        expect(
          await eventually(async () => {
            const state = await asRoot(vm(), `systemctl is-active ${UNIT}.service || true`);
            const backup = await listed();
            newest = backup?.dumps[0]?.name ?? '';
            return (
              state === 'inactive\n' && backup?.lastRun?.ok === true && newest !== '' && newest !== before
            );
          }, 5 * MINUTE),
        ).toBe(true);
        expect((await listed())?.dumps).toHaveLength(Math.min(run, 2));
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
      const dump = `${FOLDER}/${newest}`;
      expect(await asRoot(vm(), `stat -c '%U:%G %a' -- ${dump}`)).toBe('root:root 600\n');
      expect(
        await asRoot(vm(), `gzip -t -- ${dump} && gzip -cd -- ${dump} | grep -c 'CREATE TABLE .orders.'`),
      ).toBe('1\n');
      expect((await asRoot(vm(), `ls -1 -- ${FOLDER}`)).trim().split('\n')).toHaveLength(2);
    });

    it('restores a dump with the app in maintenance mode, keeping the database as it was to undo it', async () => {
      await asRoot(
        vm(),
        [
          'set -e',
          `install -d -o deploy -g deploy -m 0755 ${APP} ${APP}/releases ${APP}/releases/r1`,
          `ln -sfn releases/r1 ${APP}/current && chown -h deploy:deploy ${APP}/current`,
          `cat > ${APP}/releases/r1/artisan <<'PHP'\n<?php file_put_contents(__DIR__ . "/artisan.log", $argv[1] . "\\n", FILE_APPEND);\nPHP`,
          `chown deploy:deploy ${APP}/releases/r1/artisan`,
        ].join('\n'),
      );
      const projectId = await lab.project(section(found.php), serverId);
      const orders = async () => asRoot(vm(), sql(found, `select count(*) from ${DATABASE}.orders`));
      // The dumps hold one order; a second comes after them.
      await asRoot(vm(), sql(found, `insert ignore into ${DATABASE}.orders values (2)`));
      expect(await orders()).toBe('2\n');
      const restore = {
        area: 'backup',
        action: 'restore',
        slug: SLUG,
        projectId,
        environmentKey: ENVIRONMENT.key,
        olderAnyway: false,
      } as const;
      const newest = (await listed())!.dumps[0]!;
      const { changeSet, job } = await lab.change(serverId, {
        ...restore,
        dump: newest.name,
        beforeRestore: false,
      });
      expect(changeSet.riskClass).toBe('destructive');
      expect(changeSet.warnings).toEqual(['restoreLosesChanges', 'restoreAppDown']);
      expect(job.state).toBe('succeeded');
      expect(await orders()).toBe('1\n');
      expect(await asRoot(vm(), `cat ${APP}/releases/r1/artisan.log`)).toBe('down\nup\n');
      const [before] = (await listed())!.beforeRestore;
      expect(before?.name).toMatch(new RegExp(`^${DATABASE}-\\d{8}-\\d{6}\\.sql\\.gz$`));
      expect(await asRoot(vm(), `stat -c '%U:%G %a' -- ${FOLDER}/before-restore/${before!.name}`)).toBe(
        'root:root 600\n',
      );
      // Undo: the dump the restore took first brings the second order back.
      const undo = await lab.change(serverId, { ...restore, dump: before!.name, beforeRestore: true });
      expect(undo.job.state).toBe('succeeded');
      expect(await orders()).toBe('2\n');
    });

    it('keeps the dumps on a plain remove, with the timer and its files gone', async () => {
      const { changeSet, job } = await lab.change(serverId, {
        area: 'backup',
        action: 'remove',
        slug: SLUG,
        purge: false,
      });
      expect(changeSet.riskClass).toBe('write');
      expect(changeSet.warnings).toContain('dataStays');
      expect(job.state).toBe('succeeded');
      expect(
        await asRoot(
          vm(),
          `for f in ${FILES.script} ${FILES.service} ${FILES.timer}; do [ -e "$f" ] && echo "$f"; done; true`,
        ),
      ).toBe('');
      expect(await asRoot(vm(), `systemctl list-timers --all --no-legend ${UNIT}.timer`)).toBe('');
      expect((await asRoot(vm(), `ls -1 -- ${FOLDER}`)).trim().split('\n')).toHaveLength(2);
      expect(await listed()).toBeUndefined();
    });

    // Review of #403, item 1: before, a purge after a plain remove was NOT_FOUND, and the dumps stayed for good.
    it('purges the dumps a plain remove kept: the folder alone, at the destructive rung', async () => {
      const { changeSet, job } = await lab.change(serverId, {
        area: 'backup',
        action: 'remove',
        slug: SLUG,
        purge: true,
      });
      expect(changeSet.riskClass).toBe('destructive');
      expect(changeSet.operations).toEqual([
        expect.objectContaining({ kind: 'command', argv: ['rm', '-rf', '--', FOLDER] }),
      ]);
      expect(job.state).toBe('succeeded');
      expect(await asRoot(vm(), `[ -e ${FOLDER} ] && echo there; true`)).toBe('');
      await expect(
        lab.client.deploy.changes.plan({
          serverId,
          request: { area: 'backup', action: 'remove', slug: SLUG, purge: true },
        }),
      ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    });

    // Review of #403, item 3: under sudo, a password in /root/.my.cnf passed the old probe, though the unit can't read
    // it (ProtectHome=yes), so every dump would have failed. The probe ignores option files now.
    it('refuses a backup when the admin login needs a password, even with one in /root/.my.cnf', async () => {
      const password = randomBytes(16).toString('hex');
      const toPassword =
        found.database === 'mysql'
          ? `ALTER USER 'root'@'localhost' IDENTIFIED WITH caching_sha2_password BY '${password}'`
          : `ALTER USER root@localhost IDENTIFIED VIA mysql_native_password USING PASSWORD('${password}')`;
      const toSocket =
        found.database === 'mysql'
          ? `ALTER USER 'root'@'localhost' IDENTIFIED WITH auth_socket`
          : 'ALTER USER root@localhost IDENTIFIED VIA unix_socket';
      await asRoot(
        vm(),
        [
          'set -e',
          `install -m 0600 /dev/null /root/.my.cnf`,
          `printf '[client]\\nuser=root\\npassword=%s\\n' '${password}' > /root/.my.cnf`,
          sql(found, toPassword),
        ].join('\n'),
      );
      try {
        // root's client still gets in, with the file: the timer's unit wouldn't.
        expect(await asRoot(vm(), sql(found, 'select 1'))).toBe('1\n');
        await expect(
          lab.client.deploy.changes.plan({
            serverId,
            request: {
              area: 'backup',
              action: 'install',
              slug: `${SLUG}2`,
              engine: found.database,
              database: DATABASE,
              schedule: 'hourly',
              keep: 1,
            },
          }),
        ).rejects.toMatchObject({ data: { reason: 'backupNeedsSocketAuth' } });
      } finally {
        await asRoot(vm(), [sql(found, toSocket), 'rm -f /root/.my.cnf'].join('\n'));
      }
      expect(await asRoot(vm(), sql(found, 'select 1'))).toBe('1\n');
    });
  });
});
