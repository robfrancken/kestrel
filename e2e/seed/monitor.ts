import { expect } from '@playwright/test';
import type { CoreClient } from '@suite/rpc';

import type { PickPaths } from '../fixtures/dialogs';
import { sshKeyFile } from './connections';
import { createTestServer, DeployServer, testServers } from './deploy';

// The monitor applet's e2e seed (monitor applet design §6, WP 16.8), against the test environment's server-lab: saving
// it as a Server, a quick cycle, waiting for checks, and what the scenarios do there over SSH as the test user: the
// monitor app's known exception (suite-monitor-exception, which echoes the app's test secret), a request to its nginx
// site, and suite-ro's `adm` group given and taken back. test/env/README.md describes all of it.

/** server-lab's second login: the same keys, no sudo, in neither `adm` nor `systemd-journal`. */
export const READ_ONLY_LOGIN = 'suite-ro';
/** MONITOR_TEST_SECRET in the monitor app's .env: suite-monitor-exception writes it into the exception's message. */
export const TEST_SECRET = 'suite-test-secret-4242';
/** The monitor app's log, and so a log source's id (a file source's id is its path). */
export const APP_LOG = '/srv/monitor-app/storage/logs/laravel.log';
/** The monitor app's nginx access log, root:adm 0640: the test user reads it through sudo, suite-ro not at all. */
export const NGINX_ACCESS_LOG = '/var/log/nginx/monitor.access.log';
/** What the known exception's message starts with, and so its error group's title. */
export const EXCEPTION = 'Undefined variable $order';

/**
 * Saves server-lab as a Server reached as `login` (the test user unless said), with the test key, its host key trusted
 * through Test, as the user would; answers its id.
 */
export async function saveLab(core: CoreClient, pick: PickPaths, login?: string): Promise<string> {
  const keyPath = await sshKeyFile();
  await pick('key', [keyPath]);
  const serverId = await createTestServer(core, 'server-lab', keyPath, login);
  await testServers(core, [serverId], ['server-lab']);
  return serverId;
}

/** A window showing a server samples it every 15 s, the floor, instead of every minute. */
export async function quickCycle(core: CoreClient): Promise<void> {
  await core.settings.set({ key: 'monitor.focusedSeconds', value: 15 });
}

/** Waits for the server's first check: it is checked, and no longer checking. */
export async function firstCheckDone(core: CoreClient, serverId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const server = await core.monitor.servers.get({ serverId });
        return server.lastCheckedAt !== null && server.state !== 'checking';
      },
      { timeout: 120_000, intervals: [1_000] },
    )
    .toBe(true);
}

/**
 * Waits until every log source the login can read, the app's log among them, has been read once. A check that reads a
 * source for the first time reads its backfill, and stays quiet (MON-8): what is written after this is new, and
 * notifies.
 */
export async function sourcesRead(core: CoreClient, serverId: string): Promise<void> {
  await expect
    .poll(
      async () => {
        const sources = (await core.monitor.logs.sources({ serverId })).filter(
          (s) => s.available && s.enabled,
        );
        return sources.some((s) => s.id === APP_LOG) && sources.every((s) => s.lastReadAt !== null);
      },
      { timeout: 120_000, intervals: [1_000] },
    )
    .toBe(true);
}

/** The error group of the known exception on the server, once a check has read it. */
export async function exceptionGroup(core: CoreClient, serverId: string) {
  let found: Awaited<ReturnType<CoreClient['monitor']['errors']['list']>>['groups'][number] | undefined;
  await expect
    .poll(
      async () => {
        const { groups } = await core.monitor.errors.list({ serverId });
        found = groups.find((group) => group.title.startsWith(EXCEPTION));
        return found !== undefined;
      },
      { timeout: 120_000, intervals: [1_000] },
    )
    .toBe(true);
  return found!;
}

/** server-lab over SSH as the test user, for what a scenario does there. Close it with dispose(). */
export class MonitorLab {
  private constructor(private readonly server: DeployServer) {}

  static async connect(): Promise<MonitorLab> {
    return new MonitorLab(await DeployServer.connect('server-lab'));
  }

  /**
   * Empties the monitor app's log, so a fresh watch's backfill holds no exception an earlier run wrote. Only this spec
   * writes to it, and its tests run one after another.
   */
  async emptyAppLog(): Promise<void> {
    await this.server.sh(`: > ${APP_LOG}`);
  }

  /** Appends the known exception `times` times, as one request after another would. */
  async writeException(times = 1): Promise<void> {
    await this.server.sh(`for _ in $(seq ${Math.trunc(times)}); do suite-monitor-exception; done`);
  }

  /** Asks the monitor app's nginx site for `path` and answers the status: `/fail` is 500 and logs a RuntimeException. */
  async request(path: '/' | '/fail'): Promise<number> {
    return Number(
      await this.server.sh(
        `curl -s -o /dev/null -w '%{http_code}' -H 'Host: monitor.test' http://127.0.0.1:8080${path}`,
      ),
    );
  }

  /** Runs the fix the page offers for the read-only login's `adm` gap, through the test user's sudo. */
  async grantAdm(): Promise<void> {
    await this.server.sh(`sudo -n usermod -aG adm ${READ_ONLY_LOGIN}`);
  }

  /** Puts the read-only login back as the test environment has it: not in `adm`. */
  async revokeAdm(): Promise<void> {
    await this.server.sh(`sudo -n gpasswd -d ${READ_ONLY_LOGIN} adm >/dev/null 2>&1 || true`);
  }

  async dispose(): Promise<void> {
    await this.server.dispose();
  }
}
