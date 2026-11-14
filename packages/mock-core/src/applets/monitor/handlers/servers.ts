import { MONITOR_CHECK_KINDS } from '@suite/contracts';

import { defineMockHandlers } from '#mock-core/runtime/define';
import {
  alertChanged,
  checkNow,
  ensureCycle,
  firstCheck,
  focus,
  isMuted,
  rereadAccess,
  serverChanged,
} from '../activity';
import { newWatched } from '../fixtures';
import { startScan } from '../scanning';
import { monitorStore } from '../store';
import {
  availableServers,
  monitoredServer,
  notFound,
  refused,
  serverDetail,
  timeOf,
  watchedOf,
} from '../views';

// monitor.servers.* in the mock (monitor applet design §4.13, WP 16.6): watching is per computer and starts with a
// first check; one machine is watched once, through the login the user picks; muting keeps alerts and notifies nothing.

export default defineMockHandlers({
  'monitor.servers.list': (_params, { mock }) => {
    const watched = [...monitorStore(mock).watched.values()].flatMap((record) => {
      const server = mock.savedServers.get(record.serverId);
      return server ? [monitoredServer(mock, record, server)] : [];
    });
    return { watched, available: availableServers(mock) };
  },

  'monitor.servers.watch': ({ serverId }, { mock }) => {
    const store = monitorStore(mock);
    const server = mock.savedServers.get(serverId) ?? notFound('server', serverId);
    const already = store.watched.get(serverId);
    if (already) return monitoredServer(mock, already, server);
    const other = [...store.watched.keys()].find((id) => mock.savedServers.get(id)?.host === server.host);
    if (other !== undefined)
      refused(
        'sameMachineWatched',
        `${server.name} is a machine already watched through another Server`,
        other,
      );
    // Watching again picks up what an unwatch kept, and checks every kind again (MON-2).
    const kept = store.kept.get(serverId);
    store.kept.delete(serverId);
    const watched = kept ?? newWatched(server, mock.now().getTime());
    store.watched.set(serverId, watched);
    if (kept?.read) checkNow(mock, watched, MONITOR_CHECK_KINDS);
    else firstCheck(mock, watched);
    ensureCycle(mock);
    return monitoredServer(mock, watched, server);
  },

  'monitor.servers.unwatch': ({ serverId, deleteData }, { mock }) => {
    const store = monitorStore(mock);
    const { watched } = watchedOf(mock, serverId);
    store.watched.delete(serverId);
    store.focus.delete(serverId);
    store.live.delete(serverId);
    if (deleteData) {
      for (const [alertId, alert] of store.alerts)
        if (alert.serverId === serverId) store.alerts.delete(alertId);
    } else store.kept.set(serverId, watched);
  },

  'monitor.servers.setLogin': ({ serverId, loginServerId }, { mock }) => {
    const { watched, server } = watchedOf(mock, serverId);
    const login = mock.savedServers.get(loginServerId) ?? notFound('server', loginServerId);
    if (login.host !== server.host)
      refused(
        'otherMachine',
        `${login.name} is another machine: ${server.name} can only be read through its own`,
      );
    watched.loginServerId = login.id;
    // Another login reads other sources (§4.2): what it can read changes at once.
    rereadAccess(mock, watched);
    serverChanged(mock, serverId);
    return monitoredServer(mock, watched, server);
  },

  'monitor.servers.get': ({ serverId }, { mock }) => {
    const { watched, server } = watchedOf(mock, serverId);
    return serverDetail(mock, watched, server);
  },

  'monitor.servers.focus': ({ serverId }, { mock, origin }) => {
    watchedOf(mock, serverId);
    focus(mock, serverId, origin, true);
  },

  'monitor.servers.unfocus': ({ serverId }, { mock, origin }) => {
    watchedOf(mock, serverId);
    focus(mock, serverId, origin, false);
  },

  'monitor.servers.mute': ({ serverId, until }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    const now = mock.now().getTime();
    if (until !== null && until !== 'forever' && timeOf(until) <= now)
      refused('invalidRange', 'A mute ends in the future');
    watched.mutedUntil = until;
    const muted = isMuted(watched, now);
    for (const alert of monitorStore(mock).alerts.values())
      if (alert.serverId === serverId && alert.muted !== muted) {
        alert.muted = muted;
        alertChanged(mock, alert);
      }
    serverChanged(mock, serverId);
  },

  'monitor.servers.deleteData': ({ serverId }, { mock }) => {
    const store = monitorStore(mock);
    const { watched } = watchedOf(mock, serverId);
    for (const [alertId, alert] of store.alerts)
      if (alert.serverId === serverId) store.alerts.delete(alertId);
    // Watching goes on from empty: no history, lines or groups; services and updates are what the server has now.
    watched.dataSince = mock.now().getTime();
    watched.gaps = [];
    if (watched.read) {
      watched.read.entries = [];
      watched.read.groups.clear();
      watched.read.groupKeys.clear();
    }
    serverChanged(mock, serverId);
  },

  'monitor.servers.check': ({ serverId, checks }, { mock }) => {
    const { watched } = watchedOf(mock, serverId);
    const kinds = checks ?? MONITOR_CHECK_KINDS;
    checkNow(mock, watched, kinds);
    // Phase 2: `scan` runs a scan, as monitor.scans.run does.
    if (kinds.includes('scan')) startScan(mock, { kind: 'server', watched }, 'manual');
  },
});
