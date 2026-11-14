import {
  toSuiteError,
  type MonitorAlert,
  type MonitorErrorGroupSummary,
  type MonitorLogSource,
  type MonitorReboot,
  type MonitorServerDetail,
  type MonitorService,
  type MonitorUpdates,
  type MonitorVulnCounts,
  type SuiteError,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { serversContext } from '../composables/context';

// The server on screen (monitor applet design §5.3): its record and facts, services, log sources, open error groups,
// updates, alerts and how many vulnerabilities are open, read when it opens and kept fresh by the core's broadcasts.
// A window that shows a server focuses it, so the core samples it every monitor.focusedSeconds and sends this window
// its samples (the Health tab's).

/** A reboot's last states: the server is back (or isn't), and was checked. */
const REBOOT_ENDED: ReadonlySet<MonitorReboot['state']> = new Set(['done', 'notBack', 'checkFailed']);

export const useMonitorServerStore = defineStore('monitor.server', () => {
  const serverId = shallowRef<string | null>(null);
  const detail = shallowRef<MonitorServerDetail | null>(null);
  const services = shallowRef<MonitorService[]>([]);
  const sources = shallowRef<MonitorLogSource[]>([]);
  const groups = shallowRef<MonitorErrorGroupSummary[]>([]);
  const updates = shallowRef<MonitorUpdates | null>(null);
  const alerts = shallowRef<MonitorAlert[]>([]);
  /** The latest reboot (Phase 3, MON-33): scheduled, under way or how it ended; null when there was none. */
  const reboot = shallowRef<MonitorReboot | null>(null);
  /** Open findings by severity, for the Security tab's pill (null until read, or while the core can't say). */
  const vulnCounts = shallowRef<MonitorVulnCounts | null>(null);
  const loadError = shallowRef<SuiteError | null>(null);
  /** The sources the Logs tab opens on: a service's (Show logs), or every source. */
  const logSources = shallowRef<string[] | null>(null);

  /** Opens `id`: reads everything and focuses it; the previous one is unfocused. */
  async function open(id: string): Promise<void> {
    const { core } = serversContext();
    if (serverId.value !== null && serverId.value !== id)
      void core.monitor.servers.unfocus({ serverId: serverId.value }).catch(() => undefined);
    if (serverId.value !== id) {
      detail.value = null;
      loadError.value = null;
    }
    serverId.value = id;
    await refresh();
    void core.monitor.servers.focus({ serverId: id }).catch(() => undefined);
  }

  /** Reads the server's page again (after Check now, a mute, a login switch). */
  async function refresh(): Promise<void> {
    const id = serverId.value;
    if (id === null) return;
    const { core } = serversContext();
    try {
      const found = await core.monitor.servers.get({ serverId: id });
      if (serverId.value !== id) return;
      detail.value = found;
      loadError.value = null;
    } catch (error) {
      if (serverId.value === id) loadError.value = toSuiteError(error);
      return;
    }
    // Before the first check there is nothing else to read yet.
    if (detail.value.state === 'checking' && detail.value.lastCheckedAt === null) return;
    const [s, l, g, u, a, v, r] = await Promise.all([
      core.monitor.services.list({ serverId: id }).catch(() => []),
      core.monitor.logs.sources({ serverId: id }).catch(() => []),
      core.monitor.errors.list({ serverId: id }).catch(() => ({ groups: [], nextCursor: null })),
      core.monitor.updates.get({ serverId: id }).catch(() => null),
      core.monitor.alerts.list({ serverId: id }).catch(() => ({ alerts: [], nextCursor: null })),
      // The counts cover every open finding; the page asked for holds only the critical ones.
      core.monitor.vulns
        .list({ serverId: id, minSeverity: 'critical' })
        .then((page) => page.counts)
        .catch(() => null),
      core.monitor.reboot.get({ serverId: id }).catch(() => null),
    ]);
    if (serverId.value !== id) return;
    services.value = s;
    sources.value = l;
    groups.value = g.groups;
    updates.value = u;
    alerts.value = a.alerts;
    vulnCounts.value = v;
    reboot.value = r;
  }

  /** Leaves the page: unfocused, so the core stops sampling it for this window. */
  function close(): void {
    const id = serverId.value;
    if (id !== null)
      void serversContext()
        .core.monitor.servers.unfocus({ serverId: id })
        .catch(() => undefined);
    serverId.value = null;
  }

  /** Follows the core's broadcasts for the server on screen; returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    const stops = [
      ctx.core.on('monitor.server.changed', ({ server }) => {
        if (server.serverId !== serverId.value || !detail.value) return;
        const wasChecking = detail.value.state === 'checking';
        detail.value = { ...detail.value, ...server };
        // A check that ends (Check now, the first check) has read the rest again.
        if (wasChecking && server.state !== 'checking') void refresh();
      }),
      ctx.core.on('monitor.errors.changed', ({ serverId: id, groups: changed }) => {
        if (id !== serverId.value) return;
        const byId = new Map(changed.map((group) => [group.groupId, group]));
        const kept = groups.value.map((group) => byId.get(group.groupId) ?? group);
        const added = changed.filter((group) => !groups.value.some((g) => g.groupId === group.groupId));
        groups.value = [...added, ...kept];
      }),
      ctx.core.on('monitor.alert.changed', ({ alert }) => {
        if (alert.serverId !== serverId.value) return;
        alerts.value = [alert, ...alerts.value.filter((a) => a.alertId !== alert.alertId)];
      }),
      // A reboot moves on whichever window started it; one that ended has changed the kernel and the services.
      ctx.core.on('monitor.reboot.changed', ({ reboot: changed }) => {
        if (changed.serverId !== serverId.value) return;
        reboot.value = changed;
        if (REBOOT_ENDED.has(changed.state)) void refresh();
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }

  return {
    serverId,
    detail,
    services,
    sources,
    groups,
    updates,
    alerts,
    vulnCounts,
    reboot,
    loadError,
    logSources,
    open,
    refresh,
    close,
    listen,
  };
});
