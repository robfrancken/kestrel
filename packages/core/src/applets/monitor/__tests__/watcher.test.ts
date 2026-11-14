import { defaultSettings, type ServerChangeSet, type Settings } from '@suite/contracts';
import type { OriginPort } from '@suite/rpc';
import type { SshSession } from '@suite/ssh';
import { beforeEach, describe, expect, it } from 'vitest';

import type { MonitorChangeRequest, ServerChangeProvider } from '#core/servers/changes';
import { MONITOR_WATCH } from '#core/servers/monitor-watch';
import { defaultMonitorPrefs } from '#core/store/monitor-prefs';
import type { MonitorServerPrefs, StoredSecret } from '#core/store/types';
import { createWatcher, type WatcherDeps } from '../watcher';
import { noWatcher } from './fakes';
import type { WatcherRead } from '../seams';
import type { StoredLogSource, StoredService } from '../store';

// The monitor watcher and its channels (monitor applet design §4.10, MON-35–MON-37; WP 16.20): channels taken
// write-only, the watcher planned through the server-changes seam with the app's own rules, units and file sources,
// and applied only as a plan this core made.

const SERVER = 'srv1';
const URL = 'https://hooks.slack.com/services/T0/B0/secret-token';
const origin: OriginPort = { id: 'w1', windowId: 'window-1' };
const HASH = 'a'.repeat(64);

describe('the monitor watcher', () => {
  let read: WatcherRead;
  let siteTargets: unknown;
  let prefs: MonitorServerPrefs;
  let settings: Settings;
  let secrets: Map<string, StoredSecret>;
  let planned: MonitorChangeRequest[];
  let applied: string[];
  let watcher: ReturnType<typeof createWatcher>;

  const service = (id: string, watched: boolean, kind: StoredService['kind'] = 'systemd') =>
    ({ id, kind, name: id, watched }) as StoredService;
  const source = (id: string, locator: string, change: Partial<StoredLogSource> = {}) =>
    ({
      id,
      kind: 'laravel',
      origin: 'file',
      locator,
      root: false,
      available: true,
      ...change,
    }) as StoredLogSource;

  const changes: ServerChangeProvider = {
    plan: (serverId, request) => {
      planned.push(request);
      const changeSet = {
        changeSetId: `c${planned.length}`,
        serverId,
        hash: HASH,
        operations: [],
        warnings: [],
        rung: { rung: 'confirm' },
        context: { kind: 'server' },
        serverReaches: ['hooks.slack.com'],
        createdAt: '2026-11-14T10:00:00.000Z',
        expiresAt: '2026-11-14T10:15:00.000Z',
      } as unknown as ServerChangeSet;
      const action = request.area === 'monitorWatcher' ? request.action : 'remove';
      return Promise.resolve({ changeSet, detail: { area: 'monitorWatcher', action } });
    },
    apply: (changeSetId) => {
      applied.push(changeSetId);
      return Promise.resolve({ jobId: 'job1' });
    },
    onJobEnd: () => () => undefined,
    cancelReboot: () => Promise.resolve(),
  };

  beforeEach(() => {
    read = { ...noWatcher(), user: true, sendmail: false };
    siteTargets = [];
    prefs = { ...defaultMonitorPrefs(), pinnedUnits: ['cron.service'], rules: { disk: false } };
    settings = defaultSettings();
    secrets = new Map();
    planned = [];
    applied = [];
    const deps: WatcherDeps = {
      internals: {
        runtime: (serverId: string) => {
          if (serverId !== SERVER) throw Object.assign(new Error('No Server'), { code: 'NOT_FOUND' });
          return {
            store: {
              fact: (key: string) => (key === 'siteTargets' ? { value: siteTargets, at: 0 } : null),
              services: () => [
                service('nginx.service', true),
                service('redis-server.service', false),
                service('docker:redis', true, 'docker'),
              ],
              sources: () => [
                source('laravel:shop', '/var/www/shop/storage/logs/laravel.log'),
                source('nginx:shop', '/var/log/nginx/shop.error.log', { root: true }),
                source('journal:nginx', 'nginx.service', { origin: 'journal' }),
              ],
            },
          } as unknown as ReturnType<WatcherDeps['internals']['runtime']>;
        },
        prefs: () => prefs,
        setPrefs: (_serverId, change) => {
          prefs = change(prefs);
        },
        read: (_serverId, _origin, run) => run({} as SshSession),
      },
      store: {
        serverSecrets: {
          get: (serverId, key) => secrets.get(`${serverId}:${key}`) ?? null,
          set: (serverId, key, value) => {
            if (value === null) secrets.delete(`${serverId}:${key}`);
            else secrets.set(`${serverId}:${key}`, value);
          },
          keys: () => [],
          removeAll: () => undefined,
        },
        settings: { get: () => settings } as WatcherDeps['store']['settings'],
      },
      remote: () => ({ watcher: () => Promise.resolve(read) }),
      changes: () => changes,
      encrypt: (plaintext) => Promise.resolve({ ciphertext: `enc:${plaintext}`, backend: 'test' }),
      decrypt: ({ ciphertext }) => Promise.resolve(ciphertext.slice('enc:'.length)),
      now: () => Date.parse('2026-11-14T10:00:00Z'),
    };
    watcher = createWatcher(deps);
  });

  it('keeps a channel encrypted and shows only that it is set, the webhook’s host and format', async () => {
    await watcher.setWebhook(SERVER, 'slack', URL);
    await watcher.setEmail(SERVER, 'ops@example.com');
    expect(secrets.get(`${SERVER}:monitorWebhook`)).toEqual({ ciphertext: `enc:${URL}`, backend: 'test' });
    const view = await watcher.get(SERVER, origin);
    expect(view).toMatchObject({
      installed: false,
      drift: null,
      access: true,
      channels: { webhook: { set: true, host: 'hooks.slack.com', format: 'slack' }, email: { set: true } },
    });
    expect(JSON.stringify(view)).not.toContain('secret-token');
    expect(JSON.stringify(view)).not.toContain('ops@');
    watcher.clear(SERVER, 'webhook');
    expect((await watcher.get(SERVER, origin)).channels.webhook).toEqual({
      set: false,
      host: null,
      format: null,
    });
    expect(prefs.webhookFormat).toBeUndefined();
  });

  it('refuses a channel with nowhere to go, a server without the monitor login, and e-mail without sendmail', async () => {
    const reason = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: { data?: { reason?: string } }) => error.data?.reason,
      );
    expect(await reason(watcher.plan(SERVER, { webhook: true, email: false }, origin))).toBe(
      'channelMissing',
    );
    read = { ...read, user: false };
    expect(await reason(watcher.plan(SERVER, { webhook: false, email: false }, origin))).toBe(
      'watcherNeedsAccess',
    );
    read = { ...read, user: true };
    await watcher.setEmail(SERVER, 'ops@example.com');
    expect(await reason(watcher.plan(SERVER, { webhook: false, email: true }, origin))).toBe(
      'sendmailMissing',
    );
    // Postfix's or Exim's: there, but it can't deliver under the watcher's NoNewPrivileges.
    read = { ...read, sendmail: true, sendmailPrivileged: true };
    await expect(watcher.plan(SERVER, { webhook: false, email: true }, origin)).rejects.toMatchObject({
      code: 'INVALID_INPUT',
      message: 'This server’s sendmail needs privileges the watcher doesn’t run with',
      hint: 'Use a webhook, or install msmtp-mta.',
      data: { reason: 'sendmailMissing' },
    });
    expect(planned).toEqual([]);
    // The webhook alone is fine there.
    await watcher.setWebhook(SERVER, 'json', URL);
    await watcher.plan(SERVER, { webhook: true, email: false }, origin);
    expect(planned).toHaveLength(1);
  });

  it('plans with the app’s rules as this server has them, its watched units and the file sources the login reads', async () => {
    siteTargets = [
      { name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204, projectId: 'p1' },
    ];
    await watcher.setWebhook(SERVER, 'json', URL);
    const plan = await watcher.plan(SERVER, { webhook: true, email: false }, origin);
    expect(plan).toMatchObject({
      planId: 'c1',
      hash: HASH,
      detail: { area: 'monitorWatcher', action: 'install' },
    });
    const [request] = planned;
    expect(request?.area === 'monitorWatcher' && request.action === 'install' && request.config).toEqual({
      rules: { ...settings['monitor.rules'], disk: { ...settings['monitor.rules'].disk, enabled: false } },
      units: ['nginx.service', 'cron.service'],
      sources: [{ id: 'laravel:shop', path: '/var/www/shop/storage/logs/laravel.log', kind: 'laravel' }],
      sites: [{ name: 'shop.example.com', path: '/health', tls: true, port: 443, expect: 204 }],
      channels: { webhook: 'json', email: false },
      perHour: 6,
    });
    expect(JSON.stringify(planned)).not.toContain('secret-token');
    // Installed already: the config is rewritten.
    read = { ...read, files: read.files.map((file) => ({ ...file, state: { header: HASH, body: HASH } })) };
    expect((await watcher.plan(SERVER, { webhook: false, email: false }, origin)).detail).toEqual({
      area: 'monitorWatcher',
      action: 'apply',
    });
  });

  it('applies only a plan it made, and plans a removal', async () => {
    await expect(watcher.apply('c9', HASH, origin)).rejects.toMatchObject({
      code: 'PREVIEW_REQUIRED',
      data: { reason: 'missing' },
    });
    const removal = await watcher.remove(SERVER, origin);
    expect(planned).toEqual([{ area: 'monitorWatcher', action: 'remove' }]);
    expect(await watcher.apply(removal.planId, removal.hash, origin)).toEqual({ jobId: 'job1' });
    expect(applied).toEqual(['c1']);
  });

  it('shows the drift of its files and when it last ran', async () => {
    read = {
      ...read,
      lastRunAt: Date.parse('2026-11-14T09:55:00Z'),
      files: read.files.map((file) =>
        file.path === MONITOR_WATCH.conf
          ? { ...file, state: { header: HASH, body: 'b'.repeat(64) } }
          : { ...file, state: { header: HASH, body: HASH } },
      ),
    };
    expect(await watcher.get(SERVER, origin)).toMatchObject({
      installed: true,
      drift: 'handEdited',
      lastRunAt: '2026-11-14T09:55:00.000Z',
    });
  });
});
