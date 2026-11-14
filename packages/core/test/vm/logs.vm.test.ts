import { randomBytes } from 'node:crypto';

import type { DeployLogSource, DeployProjectSection } from '@suite/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { siteNames } from '#core/applets/deploy/changes/areas/site';
import { deployPath } from '#core/applets/deploy/changes/templates';
import {
  asRoot,
  ENVIRONMENT,
  eventually,
  provisioned,
  showsPartOf,
  STATE,
  vmCore,
  vms,
  type Vm,
  type VmCore,
} from './vm';

// An environment's logs on real Ubuntu 24.04 and 26.04 VMs (deploy Phase 4 plan §6 PR 12, DEPLOY-39;
// test/vm/README.md): the folder and kernel checks before a root read, as Ubuntu lays /var/log out, and the mask with
// the release's own awk (mawk). Run through `pnpm test:vm` only, after provision.vm.test.ts (or on VMs `provisioned`
// sets up first). A hand-made release under /var/www/vmshop, owned by the deploy user, stands in for a deploy. Each VM:
//
// - as `ubuntu` (cloud-init's passwordless sudo): PHP-FPM's log in root:syslog 0775 /var/log reads, and nginx's in
//   /var/log/nginx; that folder writable by `adm` is refused (`unsafeLogPath`), and so is every root source with
//   fs.protected_hardlinks=0 (review of #405, items 3 and the coordinator's /var/log decision);
// - as root: the app's log is `unsafeLogPath`, since the app's user could point it at any file (item 2);
// - as the deploy user, without sudo: root's sources are `sudoRequired`; the app's log reads and follows, and the
//   .env's secret after a NUL (`a\0<secret>`) shows no part of it, through mawk, on a read and on a follow.

const MINUTE = 60_000;
const PATH = '/var/www/vmshop';
const RELEASE = `${PATH}/releases/r1`;
const APP_LOG = `${RELEASE}/storage/logs/laravel.log`;
/** The app's log as the core names it: in the live release. */
const LIVE_APP_LOG = `${PATH}/current/storage/logs/laravel.log`;
const NGINX = `/var/log/nginx/${siteNames(deployPath(PATH)).name}`;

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
  environments: {
    [ENVIRONMENT.key]: {
      path: PATH,
      branch: 'main',
      site: { domains: ['vmshop.test'], tls: 'none', clientMaxBodySize: '16m' },
    },
  },
});

describe.skipIf(STATE === '')('logs on the VMs', () => {
  describe.each(['24.04', '26.04'] as const)('Ubuntu %s', (release) => {
    const vm = (): Vm => vms().find((found) => found.release === release)!;
    const secret = randomBytes(16).toString('hex');
    const marker = `vm-logs-${randomBytes(4).toString('hex')}`;
    let lab: VmCore;
    let php = '';
    /** Each login's Server record, and its Project on it. */
    const as: Record<'root' | 'ubuntu' | 'deploy', { serverId: string; projectId: string }> = {
      root: { serverId: '', projectId: '' },
      ubuntu: { serverId: '', projectId: '' },
      deploy: { serverId: '', projectId: '' },
    };
    const events: { followId: string; lines: { text: string }[] }[] = [];

    beforeAll(async () => {
      lab = vmCore();
      as.root.serverId = await lab.server(vm());
      php = (await provisioned(lab, vm(), as.root.serverId)).php;
      for (const user of ['ubuntu', 'deploy'] as const) as[user].serverId = await lab.server(vm(), user);
      for (const user of ['root', 'ubuntu', 'deploy'] as const)
        as[user].projectId = await lab.project(section(php), as[user].serverId);
      lab.client.on('deploy.logs.lines', (event) => events.push(event));
      // A release as a deploy leaves it, the deploy user's; nginx's and PHP-FPM's logs as their packages make them.
      await asRoot(
        vm(),
        [
          'set -e',
          `install -d -o deploy -g deploy -m 0755 ${PATH} ${PATH}/releases ${RELEASE} ${RELEASE}/storage ${RELEASE}/storage/logs ${PATH}/shared`,
          `ln -sfn releases/r1 ${PATH}/current && chown -h deploy:deploy ${PATH}/current`,
          `install -o deploy -g deploy -m 0640 /dev/null ${PATH}/shared/.env`,
          `printf 'APP_NAME=shop\\nDB_PASSWORD=%s\\n' '${secret}' > ${PATH}/shared/.env`,
          `install -o deploy -g deploy -m 0644 /dev/null ${APP_LOG}`,
          `printf '[2026-10-28 10:00:00] local.INFO: %s app\\n' '${marker}' >> ${APP_LOG}`,
          `install -o www-data -g adm -m 0640 /dev/null ${NGINX}.error.log`,
          `printf '2026/10/28 10:00:00 [error] %s nginx\\n' '${marker}' >> ${NGINX}.error.log`,
          `printf '[28-Oct-2026 10:00:00] NOTICE: %s fpm\\n' '${marker}' >> /var/log/php${php}-fpm.log`,
        ].join('\n'),
      );
    }, 45 * MINUTE);
    afterAll(async () => {
      lab?.close();
      await asRoot(vm(), `rm -rf ${PATH} ${NGINX}.error.log`);
    });

    const sources = async (user: keyof typeof as): Promise<Record<string, DeployLogSource>> =>
      Object.fromEntries(
        (await lab.client.deploy.logs.sources({ ...as[user], environmentKey: ENVIRONMENT.key })).sources.map(
          (source) => [source.id, source],
        ),
      );
    const read = async (user: keyof typeof as, source: string): Promise<string[]> =>
      (await lab.client.deploy.logs.read({ ...as[user], environmentKey: ENVIRONMENT.key, source })).lines.map(
        (line) => line.text,
      );

    it('reads root’s logs through Ubuntu’s /var/log and /var/log/nginx with passwordless sudo', async () => {
      if (release === '24.04')
        expect(await asRoot(vm(), "stat -c '%U:%G %a' /var/log")).toBe('root:syslog 775\n');
      expect(await asRoot(vm(), "stat -c '%U:%G %a' /var/log/nginx")).toBe('root:adm 755\n');
      const found = await sources('ubuntu');
      expect(found['phpFpm']).toMatchObject({
        available: true,
        reason: null,
        path: `/var/log/php${php}-fpm.log`,
      });
      expect(found['nginxError']).toMatchObject({ available: true, reason: null });
      expect((await read('ubuntu', 'phpFpm')).some((line) => line.includes(`${marker} fpm`))).toBe(true);
      expect((await read('ubuntu', 'nginxError')).some((line) => line.includes(`${marker} nginx`))).toBe(
        true,
      );
    });

    it('refuses a log in a folder the adm group can write', async () => {
      await asRoot(vm(), 'chmod 0775 /var/log/nginx');
      try {
        const found = await sources('ubuntu');
        expect(found['nginxError']).toMatchObject({ available: false, reason: 'unsafeLogPath' });
        expect(found['phpFpm']).toMatchObject({ available: true });
        await expect(
          lab.client.deploy.logs.read({
            ...as.ubuntu,
            environmentKey: ENVIRONMENT.key,
            source: 'nginxError',
          }),
        ).rejects.toMatchObject({ code: 'INVALID_INPUT', data: { reason: 'sourceUnavailable' } });
      } finally {
        await asRoot(vm(), 'chmod 0755 /var/log/nginx');
      }
    });

    it('refuses every root log while the kernel lets others hard-link files they don’t own', async () => {
      await asRoot(vm(), 'sysctl -qw fs.protected_hardlinks=0');
      try {
        const found = await sources('ubuntu');
        expect(found['phpFpm']).toMatchObject({ available: false, reason: 'unsafeLogPath' });
        expect(found['nginxError']).toMatchObject({ available: false, reason: 'unsafeLogPath' });
      } finally {
        await asRoot(vm(), 'sysctl -qw fs.protected_hardlinks=1');
      }
      expect((await sources('ubuntu'))['phpFpm']).toMatchObject({ available: true });
    });

    it('reads no app log as root: the app’s user could point it anywhere', async () => {
      const found = await sources('root');
      expect(found['app']).toMatchObject({ available: false, reason: 'unsafeLogPath' });
      expect(found['phpFpm']).toMatchObject({ available: true });
    });

    it('reads the app’s log as the deploy user, and names root’s sources sudoRequired', async () => {
      const found = await sources('deploy');
      expect(found['app']).toMatchObject({ available: true, reason: null, path: LIVE_APP_LOG });
      for (const id of ['nginxError', 'phpFpm'])
        expect(found[id], id).toMatchObject({ available: false, reason: 'sudoRequired' });
      expect((await read('deploy', 'app')).some((line) => line.includes(`${marker} app`))).toBe(true);
    });

    // The PR 4 review's follow-up: mawk, Ubuntu's awk, and a NUL before a secret the mask must hide.
    it('shows no part of the .env’s secret after a NUL, through mawk, on a read and on a follow', async () => {
      expect(await asRoot(vm(), 'awk -W version 2>&1 | head -n 1')).toMatch(/mawk/);
      const append = (tag: string) =>
        asRoot(
          vm(),
          [
            `printf 'a\\0%s\\n' '${secret}' >> ${APP_LOG}`,
            `printf '%s plain %s end\\n' '${tag}' '${secret}' >> ${APP_LOG}`,
          ].join('\n'),
        );
      await append(`${marker}-read`);
      const lines = await read('deploy', 'app');
      expect(lines.some((line) => showsPartOf(line, secret))).toBe(false);
      expect(lines).toContain(`${marker}-read plain **** end`);

      const { followId } = await lab.client.deploy.logs.follow({
        ...as.deploy,
        environmentKey: ENVIRONMENT.key,
        source: 'app',
      });
      try {
        // The follow starts at the file's end: lines appended until one arrives.
        const followed = () =>
          events
            .filter((event) => event.followId === followId)
            .flatMap((event) => event.lines.map((line) => line.text));
        expect(
          await eventually(async () => {
            await append(`${marker}-follow`);
            return followed().includes(`${marker}-follow plain **** end`);
          }, 2 * MINUTE),
        ).toBe(true);
        expect(followed().some((line) => showsPartOf(line, secret))).toBe(false);
      } finally {
        await lab.client.deploy.logs.unfollow({ followId });
      }
      // Unfollow ends the tail on the Server: none of the app's log is left (`[t]` keeps pgrep's own shell out).
      expect(
        await eventually(
          async () => (await asRoot(vm(), `pgrep -f -- '[t]ail .*${LIVE_APP_LOG}' || true`)) === '',
          30_000,
        ),
      ).toBe(true);
    });
  });
});
