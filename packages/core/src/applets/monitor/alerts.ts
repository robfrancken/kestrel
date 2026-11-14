import type { MonitorAlert, MonitorRuleId, MonitorRules, MonitorSeverity } from '@suite/contracts';

import type { AppStore, MonitorAlertRecord } from '#core/store/types';
import { reminderDays, type RuleResult } from './rules';

// Monitor applet design §4.11: alerts from the rules' conditions. An alert opens firing and notifies once; a higher
// severity or a larger set notifies again (escalation); a rule with a reminder notifies again after its interval while
// still firing; two checks in a row without the condition resolve it, and serviceDown, unreachable and hostKeyChanged
// say so ("web-1 · nginx is back"). Snoozed alerts are still evaluated and notify after the snooze. A muted Server
// notifies nothing. A Server's first check notifies one summary instead of each alert, and at most
// `monitor.notifications.perServerPerHour` go out per Server an hour: the rest fold into one.

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** Checks in a row without the condition that resolve an alert. */
export const CLEAR_CHECKS = 2;
/** The rules whose recovery is worth a notification. */
const RECOVERS: ReadonlySet<MonitorRuleId> = new Set(['serviceDown', 'unreachable', 'hostKeyChanged']);

const RANK: Record<MonitorSeverity, number> = { info: 0, low: 1, medium: 2, high: 3, critical: 4 };

export interface AlertNotice {
  serverId: string;
  level: 'info' | 'success' | 'error';
  title: string;
  body: string;
  /** The alert it opens; null for a summary. */
  alertId: string | null;
}

export interface AlertsDeps {
  store: Pick<AppStore, 'monitorAlerts'>;
  now: () => number;
  notify: (notice: AlertNotice) => void;
  changed: (alert: MonitorAlertRecord) => void;
}

export interface ReconcileOptions {
  serverId: string;
  serverName: string;
  rules: MonitorRules;
  perHour: number;
  /** The Server's first check (or a source's backfill): open quietly, then one summary. */
  quiet: boolean;
  muted: boolean;
}

export interface Alerts {
  reconcile(result: RuleResult, options: ReconcileOptions): void;
  /** monitor.alerts.snooze: NOT_FOUND for an unknown alert. */
  snooze(alertId: string, until: string): MonitorAlertRecord;
  /** The contract's alert: `muted` from its Server's mute. */
  view(alert: MonitorAlertRecord, muted: boolean): MonitorAlert;
}

const levelOf = (severity: MonitorSeverity): AlertNotice['level'] =>
  RANK[severity] >= RANK.high ? 'error' : 'info';
const clearChecks = (alert: MonitorAlertRecord): number =>
  typeof alert.data['clearChecks'] === 'number' ? alert.data['clearChecks'] : 0;
const sizeOf = (alert: MonitorAlertRecord): number =>
  typeof alert.data['size'] === 'number' ? alert.data['size'] : 1;
const keyOf = (rule: MonitorRuleId, subject: string | null): string => `${rule}\u0000${subject ?? ''}`;

export function createAlerts({ store, now, notify, changed }: AlertsDeps): Alerts {
  /** Each Server's notification times in the last hour, and when it last folded. */
  const sent = new Map<string, { times: number[]; foldedAt: number }>();

  return {
    reconcile(result, options) {
      const at = now();
      const iso = new Date(at).toISOString();
      const notices: AlertNotice[] = [];
      let opened = 0;
      const update = (
        alert: MonitorAlertRecord,
        patch: Parameters<AppStore['monitorAlerts']['update']>[1],
      ) => {
        const next = store.monitorAlerts.update(alert.alertId, patch);
        changed(next);
        return next;
      };
      const say = (alert: MonitorAlertRecord, level: AlertNotice['level'], title = alert.title) =>
        notices.push({ serverId: options.serverId, level, title, body: alert.body, alertId: alert.alertId });

      const holding = new Set(result.conditions.map((c) => keyOf(c.ruleId, c.subject)));
      for (const condition of result.conditions) {
        const fields = {
          severity: condition.severity,
          title: condition.title,
          body: condition.body,
          data: { ...condition.data, size: condition.size, clearChecks: 0 },
        };
        const live = store.monitorAlerts.live(options.serverId, condition.ruleId, condition.subject);
        if (!live) {
          const alert = store.monitorAlerts.open({
            serverId: options.serverId,
            ruleId: condition.ruleId,
            subject: condition.subject,
            ...fields,
            openedAt: iso,
          });
          changed(alert);
          opened += 1;
          if (!options.quiet) say(alert, levelOf(condition.severity));
          continue;
        }
        const snoozed =
          live.state === 'snoozed' && live.snoozedUntil !== null && Date.parse(live.snoozedUntil) > at;
        if (snoozed) {
          update(live, { ...fields, changedAt: iso });
          continue;
        }
        const escalated = RANK[condition.severity] > RANK[live.severity] || condition.size > sizeOf(live);
        const reminder = reminderDays(condition.ruleId, options.rules);
        const remind =
          reminder !== null &&
          live.notifiedAt !== null &&
          at - Date.parse(live.notifiedAt) >= reminder * DAY_MS;
        const wake = live.state === 'snoozed';
        const same =
          live.severity === condition.severity &&
          live.title === condition.title &&
          live.body === condition.body &&
          sizeOf(live) === condition.size &&
          clearChecks(live) === 0;
        // Unchanged and nothing to say: no write, no event.
        if (same && !escalated && !remind && !wake) continue;
        const next = update(live, { ...fields, state: 'firing', snoozedUntil: null, changedAt: iso });
        if (escalated || remind || wake) say(next, levelOf(condition.severity));
      }

      // Evaluated rules whose condition no longer holds: resolved after CLEAR_CHECKS checks in a row.
      for (const live of result.evaluated.size === 0 ? [] : store.monitorAlerts.liveFor(options.serverId)) {
        if (!result.evaluated.has(live.ruleId) || holding.has(keyOf(live.ruleId, live.subject))) continue;
        const clear = clearChecks(live) + 1;
        if (clear < CLEAR_CHECKS) {
          update(live, { data: { ...live.data, clearChecks: clear }, changedAt: iso });
          continue;
        }
        const resolved = update(live, {
          state: 'resolved',
          resolvedAt: iso,
          snoozedUntil: null,
          data: { ...live.data, clearChecks: clear },
          changedAt: iso,
        });
        if (RECOVERS.has(live.ruleId) && live.notifiedAt !== null)
          notices.push({
            serverId: options.serverId,
            level: 'success',
            title: recoveryTitle(live, options.serverName),
            body: 'It’s fine again.',
            alertId: resolved.alertId,
          });
      }

      if (options.quiet && opened > 0)
        notices.push({
          serverId: options.serverId,
          level: 'info',
          title: `${options.serverName}: the first check found ${opened === 1 ? '1 thing' : `${opened} things`} to look at`,
          body: 'Open the server to see them.',
          alertId: null,
        });
      if (options.muted) return;
      deliver(options, notices, at);
    },
    snooze(alertId, until) {
      const alert = store.monitorAlerts.get(alertId);
      const next = store.monitorAlerts.update(alertId, {
        state: alert?.state === 'resolved' ? 'resolved' : 'snoozed',
        snoozedUntil: until,
        changedAt: new Date(now()).toISOString(),
      });
      changed(next);
      return next;
    },
    view(alert, muted) {
      return {
        alertId: alert.alertId,
        serverId: alert.serverId,
        ruleId: alert.ruleId,
        subject: alert.subject,
        severity: alert.severity,
        state: alert.state,
        title: alert.title,
        body: alert.body,
        openedAt: alert.openedAt,
        changedAt: alert.changedAt,
        resolvedAt: alert.resolvedAt,
        snoozedUntil: alert.snoozedUntil,
        muted,
        sentByWatcher: alert.sentByWatcher,
      };
    },
  };

  /** Sends what the rate limit allows, folding the rest into one notice an hour, and stamps what was notified. */
  function deliver(options: ReconcileOptions, notices: readonly AlertNotice[], at: number): void {
    const window = sent.get(options.serverId) ?? { times: [], foldedAt: 0 };
    window.times = window.times.filter((t) => at - t < HOUR_MS);
    sent.set(options.serverId, window);
    let folded = 0;
    for (const notice of notices) {
      if (window.times.length >= options.perHour) {
        folded += 1;
        continue;
      }
      window.times.push(at);
      notify(notice);
      if (notice.alertId !== null && notice.level !== 'success') {
        const stamp = new Date(at).toISOString();
        changed(store.monitorAlerts.update(notice.alertId, { notifiedAt: stamp, changedAt: stamp }));
      }
    }
    if (folded > 0 && at - window.foldedAt >= HOUR_MS) {
      window.foldedAt = at;
      notify({
        serverId: options.serverId,
        level: 'info',
        title: `${folded === 1 ? '1 more alert' : `${folded} more alerts`} on ${options.serverName}`,
        body: 'Open the server to see them.',
        alertId: null,
      });
    }
  }
}

/** "web-1 · nginx is back": the service's name is in the alert's data. */
function recoveryTitle(alert: MonitorAlertRecord, serverName: string): string {
  const name = alert.data['name'];
  if (alert.ruleId === 'serviceDown' && typeof name === 'string') return `${serverName} · ${name} is back`;
  if (alert.ruleId === 'hostKeyChanged') return `${serverName} · Host key reviewed`;
  return `${serverName} is back`;
}
