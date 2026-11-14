import { defaultMonitorRules, type MonitorRuleId } from '@suite/contracts';
import { beforeEach, describe, expect, it } from 'vitest';

import { createMemoryStore } from '#core/store/memory';
import type { AppStore, MonitorAlertRecord } from '#core/store/types';
import { createAlerts, type AlertNotice, type Alerts, type ReconcileOptions } from '../alerts';
import type { Condition, RuleResult } from '../rules';
import type { WatcherAlert } from '../seams';

// Monitor applet design §4.11: alerts open, escalate, remind, resolve, snooze, mute, stay quiet on a first check and
// keep to the hourly limit.

const T0 = Date.UTC(2026, 11, 1, 10, 0, 0);
const DAY = 86_400_000;

const down = (unit: string, severity: Condition['severity'] = 'high'): Condition => ({
  ruleId: 'serviceDown',
  subject: `${unit}.service`,
  severity,
  title: `web-1 · ${unit} is down`,
  body: `${unit} is failed in 2 checks in a row.`,
  size: 1,
  data: { name: unit },
});
const result = (rules: MonitorRuleId[], conditions: Condition[]): RuleResult => ({
  evaluated: new Set(rules),
  conditions,
});

describe('monitor alerts', () => {
  let store: AppStore;
  let now: number;
  let notices: AlertNotice[];
  let changes: MonitorAlertRecord[];
  let alerts: Alerts;
  let serverId: string;
  const options = (overrides: Partial<ReconcileOptions> = {}): ReconcileOptions => ({
    serverId,
    serverName: 'web-1',
    rules: defaultMonitorRules(),
    perHour: 6,
    quiet: false,
    muted: false,
    ...overrides,
  });

  beforeEach(() => {
    store = createMemoryStore();
    serverId = store.servers.insert({
      name: 'web-1',
      host: 'web-1.example.com',
      port: 22,
      user: 'deploy',
      auth: 'agent',
      keyPath: null,
      jumpHosts: [],
      environment: 'production',
      color: null,
      secretPolicy: 'store',
    }).id;
    store.monitorServers.watch(serverId, new Date(T0).toISOString());
    now = T0;
    notices = [];
    changes = [];
    alerts = createAlerts({
      store,
      now: () => now,
      notify: (n) => notices.push(n),
      changed: (a) => changes.push(a),
    });
  });

  it('opens and notifies once, stays quiet while unchanged, and resolves after two clear checks with a recovery', () => {
    alerts.reconcile(result(['serviceDown'], [down('nginx')]), options());
    expect(notices).toEqual([expect.objectContaining({ level: 'error', title: 'web-1 · nginx is down' })]);
    const [alert] = store.monitorAlerts.liveFor(serverId);
    expect(alert?.notifiedAt).toBe(new Date(T0).toISOString());

    changes = [];
    now += 60_000;
    alerts.reconcile(result(['serviceDown'], [down('nginx')]), options());
    expect(notices).toHaveLength(1);
    expect(changes).toEqual([]);

    // A cycle that didn't evaluate serviceDown leaves it alone.
    alerts.reconcile(result(['disk'], []), options());
    alerts.reconcile(result(['disk'], []), options());
    expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);

    alerts.reconcile(result(['serviceDown'], []), options());
    expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);
    alerts.reconcile(result(['serviceDown'], []), options());
    expect(store.monitorAlerts.liveFor(serverId)).toEqual([]);
    expect(notices.at(-1)).toMatchObject({ level: 'success', title: 'web-1 · nginx is back' });
  });

  it('notifies again on a higher severity or a larger set, and for a reminder after its days', () => {
    alerts.reconcile(result(['serviceDown'], [down('nginx', 'medium')]), options());
    alerts.reconcile(result(['serviceDown'], [down('nginx', 'high')]), options());
    expect(notices.map((n) => n.level)).toEqual(['info', 'error']);

    const updates = (size: number): Condition => ({
      ruleId: 'securityUpdates',
      subject: null,
      severity: 'high',
      title: `web-1 · ${size} security updates waiting over 3 days`,
      body: 'openssl',
      size,
      data: {},
    });
    alerts.reconcile(result(['securityUpdates'], [updates(2)]), options());
    alerts.reconcile(result(['securityUpdates'], [updates(2)]), options());
    alerts.reconcile(result(['securityUpdates'], [updates(3)]), options());
    expect(notices.filter((n) => n.title.includes('security'))).toHaveLength(2);
    now += 7 * DAY;
    alerts.reconcile(result(['securityUpdates'], [updates(3)]), options());
    expect(notices.filter((n) => n.title.includes('security'))).toHaveLength(3);
  });

  it('keeps a snoozed alert evaluated, quiet, and notifies after the snooze if it still fires', () => {
    alerts.reconcile(result(['serviceDown'], [down('nginx')]), options());
    const [alert] = store.monitorAlerts.liveFor(serverId);
    alerts.snooze(alert!.alertId, new Date(T0 + 3_600_000).toISOString());
    expect(store.monitorAlerts.get(alert!.alertId)?.state).toBe('snoozed');
    alerts.reconcile(result(['serviceDown'], [down('nginx', 'critical')]), options());
    expect(notices).toHaveLength(1);
    now = T0 + 3_600_001;
    alerts.reconcile(result(['serviceDown'], [down('nginx', 'critical')]), options());
    expect(notices).toHaveLength(2);
    expect(store.monitorAlerts.get(alert!.alertId)).toMatchObject({ state: 'firing', snoozedUntil: null });
  });

  it('opens a first check’s alerts quietly with one summary, and notifies nothing for a muted Server', () => {
    alerts.reconcile(result(['serviceDown'], [down('nginx'), down('redis')]), options({ quiet: true }));
    expect(notices).toEqual([
      expect.objectContaining({ title: 'web-1: the first check found 2 things to look at', alertId: null }),
    ]);
    notices = [];
    alerts.reconcile(
      result(['serviceDown'], [down('nginx'), down('redis'), down('php8.3-fpm')]),
      options({ muted: true }),
    );
    expect(notices).toEqual([]);
    expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(3);
    expect(alerts.view(store.monitorAlerts.liveFor(serverId)[0]!, true).muted).toBe(true);
  });

  it('sends at most the hourly limit, folding the rest into one notice an hour', () => {
    const units = ['a', 'b', 'c', 'd', 'e'];
    alerts.reconcile(
      result(
        ['serviceDown'],
        units.map((u) => down(u)),
      ),
      options({ perHour: 3 }),
    );
    expect(notices.map((n) => n.title)).toEqual([
      'web-1 · a is down',
      'web-1 · b is down',
      'web-1 · c is down',
      '2 more alerts on web-1',
    ]);
    alerts.reconcile(
      result(
        ['serviceDown'],
        [...units, 'f'].map((u) => down(u)),
      ),
      options({ perHour: 3 }),
    );
    expect(notices).toHaveLength(4);
    now += 3_600_000;
    alerts.reconcile(
      result(
        ['serviceDown'],
        [...units, 'f', 'g'].map((u) => down(u)),
      ),
      options({ perHour: 3 }),
    );
    expect(notices.at(-1)?.title).toBe('web-1 · g is down');
  });

  describe('what the watcher sent while the app was closed (§4.10, MON-37)', () => {
    const sent = (overrides: Partial<WatcherAlert> = {}): WatcherAlert => ({
      ruleId: 'serviceDown',
      subject: 'nginx.service',
      severity: 'high',
      state: 'firing',
      firedAt: T0 - 3 * 3_600_000,
      sentAt: T0 - 3 * 3_600_000,
      via: 'webhook',
      size: 1,
      title: 'nginx is down',
      ...overrides,
    });

    it('becomes the alert, marked as sent by the server, and the rules notify nothing for it again', () => {
      const since = alerts.fromWatcher(
        [sent(), sent({ subject: 'php8.3-fpm.service', sentAt: null, via: null })],
        {
          serverId,
          serverName: 'web-1',
          since: 0,
        },
      );
      expect(since).toBe(T0 - 3 * 3_600_000);
      const [alert] = store.monitorAlerts.liveFor(serverId);
      expect(alert).toMatchObject({
        title: 'web-1 · nginx is down',
        sentByWatcher: { at: new Date(since).toISOString(), via: 'webhook' },
        notifiedAt: new Date(since).toISOString(),
      });
      // One the hourly limit held back on the Server isn't the app's: its own check tells it.
      expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);
      alerts.reconcile(result(['serviceDown'], [down('nginx')]), options());
      expect(notices).toEqual([]);
      // Read again later: nothing sent since is taken twice.
      expect(alerts.fromWatcher([sent()], { serverId, serverName: 'web-1', since })).toBe(since);
      expect(store.monitorAlerts.liveFor(serverId)).toHaveLength(1);
    });

    it('marks the app’s own alert it also sent, and follows the watcher for a rule only it judges', () => {
      alerts.reconcile(result(['serviceDown'], [down('nginx')]), options());
      now += 3_600_000;
      alerts.fromWatcher([sent({ sentAt: now - 60_000 })], { serverId, serverName: 'web-1', since: 0 });
      expect(store.monitorAlerts.liveFor(serverId)[0]?.sentByWatcher?.via).toBe('webhook');

      const certificate = sent({
        ruleId: 'certificate',
        subject: 'shop.example.com',
        severity: 'critical',
        title: 'The certificate for shop.example.com expires in 2 days',
        sentAt: now - 30_000,
      });
      alerts.fromWatcher([certificate], { serverId, serverName: 'web-1', since: now - 60_000 });
      expect(store.monitorAlerts.live(serverId, 'certificate', 'shop.example.com')?.state).toBe('firing');
      alerts.fromWatcher([{ ...certificate, state: 'resolved' }], {
        serverId,
        serverName: 'web-1',
        since: now,
      });
      expect(store.monitorAlerts.live(serverId, 'certificate', 'shop.example.com')).toBeNull();
      // The app judges serviceDown itself: the watcher's word doesn't resolve it.
      expect(store.monitorAlerts.live(serverId, 'serviceDown', 'nginx.service')?.state).toBe('firing');
      expect(notices.map((n) => n.title)).toEqual(['web-1 · nginx is down']);
    });
  });
});
