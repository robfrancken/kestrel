import type { MonitorAlert } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import type { MockState } from '#mock-core/runtime/state';
import { alertChanged, serverChanged } from '../activity';
import { monitorStore } from '../store';
import { notFound, pageOf, refused, timeOf, watchedOf } from '../views';

// monitor.alerts.* and monitor.rules.setForServer in the mock (monitor applet design §4.11, MON-16): alerts newest
// first; a snoozed one is still evaluated and fires again when its snooze ends; a rule can be switched off per server.

const PAGE = 50;

/** A snooze that has ended is firing again; read lazily, as the list or a snooze reads it. */
function current(mock: MockState, alert: MonitorAlert): MonitorAlert {
  if (
    alert.state === 'snoozed' &&
    alert.snoozedUntil !== null &&
    Date.parse(alert.snoozedUntil) <= mock.now().getTime()
  ) {
    alert.state = 'firing';
    alert.snoozedUntil = null;
    alert.changedAt = mock.iso();
  }
  return alert;
}

export default defineMockHandlers({
  'monitor.alerts.list': ({ serverId, state, cursor }, { mock }) => {
    const store = monitorStore(mock);
    if (serverId !== undefined) watchedOf(mock, serverId);
    const alerts = [...store.alerts.values()]
      .map((alert) => current(mock, alert))
      .filter((alert) => store.watched.has(alert.serverId))
      .filter(
        (alert) =>
          (serverId === undefined || alert.serverId === serverId) &&
          (state === undefined || alert.state === state),
      )
      .sort((a, b) => Date.parse(b.changedAt) - Date.parse(a.changedAt));
    const { page, nextCursor } = pageOf(alerts, cursor, PAGE);
    return { alerts: structuredClone(page), nextCursor };
  },

  'monitor.alerts.snooze': ({ alertId, until }, { mock }) => {
    const store = monitorStore(mock);
    const found = store.alerts.get(alertId);
    if (!found || !store.watched.has(found.serverId)) return notFound('alert', alertId);
    const alert = current(mock, found);
    if (timeOf(until) <= mock.now().getTime()) refused('invalidRange', 'A snooze ends in the future');
    // A resolved alert has nothing left to snooze.
    if (alert.state === 'resolved') return;
    alert.state = 'snoozed';
    alert.snoozedUntil = new Date(timeOf(until)).toISOString();
    alert.changedAt = mock.iso();
    alertChanged(mock, alert);
    serverChanged(mock, alert.serverId);
  },

  'monitor.rules.setForServer': ({ serverId, ruleId, enabled }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    if (enabled) watched.rulesOff.delete(ruleId);
    else watched.rulesOff.add(ruleId);
  },
});
