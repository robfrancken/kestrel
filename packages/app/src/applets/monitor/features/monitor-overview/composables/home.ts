import type { FeatureContext, HomeLine, HomeNotice } from '#app/shell/types';
import { useMonitorServersStore } from '../stores/servers';
import { useMonitorUiStore } from '../stores/ui';

// The monitor applet's row on Home (monitor applet design §5.6, UI design pass §3): one line of state for the window's
// Project ("2 servers healthy · 1 reboot needed"), and a notice while a critical alert fires, whose button opens it.
// Returns the function that removes it.

export function registerHomeTool(ctx: FeatureContext): () => void {
  const store = useMonitorServersStore();
  const t = (key: string, params?: Record<string, unknown>, plural?: number): string =>
    ctx.i18n.t(key, params, plural);

  const state = (): HomeLine | null => {
    const servers = store.watched;
    if (!store.loaded || servers.length === 0) return null;
    const healthy = servers.filter((s) => s.state === 'ok').length;
    const reboots = servers.filter((s) => s.counts.rebootRequired).length;
    const problems = servers.filter((s) => s.state === 'problem' || s.state === 'unreachable').length;
    const parts = [t('monitor.home.healthy', { count: healthy }, healthy)];
    if (reboots > 0) parts.push(t('monitor.home.reboots', { count: reboots }, reboots));
    if (problems > 0) parts.push(t('monitor.home.problems', { count: problems }, problems));
    return { text: parts.join(' · '), tone: problems > 0 ? 'danger' : reboots > 0 ? 'warning' : 'success' };
  };

  const notice = (): HomeNotice | null => {
    const alert = store.firing.find((a) => a.severity === 'critical' && !a.muted);
    if (!alert) return null;
    const server = store.serverOf(alert.serverId);
    return {
      tone: 'failed',
      text: t('monitor.home.alert', { server: server?.name ?? '', title: alert.title }),
      action: {
        label: 'monitor.home.openAlert',
        run: () => useMonitorUiStore().openAlert(alert.serverId, alert.alertId),
      },
    };
  };

  return ctx.home.tool({ applet: 'monitor', state, notice });
}
