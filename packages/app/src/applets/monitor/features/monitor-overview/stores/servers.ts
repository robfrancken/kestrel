import { toSuiteError, type MonitorAlert, type MonitorServerList, type SuiteError } from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { overviewContext } from '../composables/context';

// The watched Servers and their firing alerts (monitor applet design §5.2), read once and kept fresh by the core's
// broadcasts: monitor.server.changed replaces a record, monitor.alert.changed an alert. With a Project open, the lists
// show only the Servers linked to its environments (principle 9).

export const useMonitorServersStore = defineStore('monitor.servers', () => {
  const settings = useSettingsStore();
  const workspace = useWorkspaceStore();
  const list = shallowRef<MonitorServerList | null>(null);
  const alerts = shallowRef<MonitorAlert[]>([]);
  const loadError = shallowRef<SuiteError | null>(null);
  /** Each server's CPU over the last hour, for its row's sparkline. */
  const trends = shallowRef<ReadonlyMap<string, number[]>>(new Map());
  /** When the oldest security update the shown servers wait for was first seen; null when none waits. */
  const oldestSecurity = shallowRef<string | null>(null);
  /** Errors an hour across the shown servers, the last 24 hours, oldest first. */
  const errorsHourly = shallowRef<number[]>([]);

  const projectId = computed(() =>
    settings.settings['labs.projects'] ? (workspace.activeProject?.projectId ?? null) : null,
  );
  /** The watched Servers this window shows: its Project's, or every one under No project. */
  const watched = computed(() => {
    const all = list.value?.watched ?? [];
    const id = projectId.value;
    return id === null ? all : all.filter((server) => server.links.some((link) => link.projectId === id));
  });
  const shownIds = computed(() => new Set(watched.value.map((server) => server.serverId)));
  /** Firing alerts of the shown Servers, newest first. */
  const firing = computed(() =>
    alerts.value
      .filter((alert) => alert.state === 'firing' && shownIds.value.has(alert.serverId))
      .sort((a, b) => Date.parse(b.changedAt) - Date.parse(a.changedAt)),
  );
  const available = computed(() => list.value?.available ?? []);
  const loaded = computed(() => list.value !== null);

  async function load(): Promise<void> {
    const { core } = overviewContext();
    try {
      const [servers, page] = await Promise.all([
        core.monitor.servers.list({}),
        core.monitor.alerts.list({}),
      ]);
      list.value = servers;
      alerts.value = page.alerts;
      loadError.value = null;
      void readExtras();
    } catch (error) {
      loadError.value = toSuiteError(error);
    }
  }

  /** The rows' trends, the oldest security update and the day's errors: what the tiles and rows draw beside the list. */
  async function readExtras(): Promise<void> {
    const { core } = overviewContext();
    const now = Date.now();
    const shown = watched.value.filter((server) => server.state !== 'checking');
    const [series, updates, errors] = await Promise.all([
      Promise.all(
        shown.map((server) =>
          core.monitor.health
            .series({
              serverId: server.serverId,
              metrics: ['cpu.busy'],
              from: new Date(now - 3_600_000).toISOString(),
              to: new Date(now).toISOString(),
              maxPoints: 30,
            })
            .then((found) => [server.serverId, found.series[0]?.points.map((p) => p.avg) ?? []] as const)
            .catch(() => [server.serverId, []] as const),
        ),
      ),
      Promise.all(
        shown
          .filter((server) => server.counts.securityUpdates > 0)
          .map((server) => core.monitor.updates.get({ serverId: server.serverId }).catch(() => null)),
      ),
      core.monitor.errors.list({ status: 'open' }).catch(() => null),
    ]);
    trends.value = new Map(series);
    const firstSeen = updates
      .flatMap((found) => found?.pending.filter((u) => u.security).map((u) => u.firstSeenAt) ?? [])
      .sort();
    oldestSecurity.value = firstSeen[0] ?? null;
    const hourly = Array<number>(24).fill(0);
    for (const group of errors?.groups ?? [])
      if (shownIds.value.has(group.serverId))
        group.hourly.forEach(
          (n, i) => (hourly[i + 24 - group.hourly.length] = (hourly[i + 24 - group.hourly.length] ?? 0) + n),
        );
    errorsHourly.value = hourly;
  }

  function serverOf(serverId: string) {
    return list.value?.watched.find((server) => server.serverId === serverId) ?? null;
  }

  /** Follows the core's broadcasts; returns the function that stops. */
  function listen(ctx: FeatureContext): () => void {
    const stops = [
      ctx.core.on('monitor.server.changed', ({ server }) => {
        const current = list.value;
        if (!current) return;
        const known = current.watched.some((s) => s.serverId === server.serverId);
        list.value = {
          ...current,
          watched: known
            ? current.watched.map((s) => (s.serverId === server.serverId ? server : s))
            : [...current.watched, server],
          available: current.available.filter((s) => s.serverId !== server.serverId),
        };
      }),
      ctx.core.on('monitor.alert.changed', ({ alert }) => {
        const others = alerts.value.filter((a) => a.alertId !== alert.alertId);
        alerts.value = [alert, ...others];
      }),
    ];
    return () => {
      for (const stop of stops) stop();
    };
  }

  return {
    list,
    alerts,
    loadError,
    trends,
    oldestSecurity,
    errorsHourly,
    projectId,
    watched,
    firing,
    available,
    loaded,
    load,
    serverOf,
    listen,
  };
});
