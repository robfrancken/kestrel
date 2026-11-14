import type { MonitorChangePlan } from '@suite/contracts';
import { computed, shallowRef } from 'vue';

import { useShell } from '#app/shell/use-shell';
import { useMonitorServerStore } from '../stores/server';

// A server page's upkeep (monitor applet design §4.9; MON-32 to MON-34), for the Updates, Services and Security tabs:
// which plan the dialog shows (every pending security update, a reboot, or restarting units), how it is planned and
// applied, and what follows: a reboot shows its state in the Updates tab's Kernel card, so its dialog closes once it is
// scheduled; anything else reads the page again.

export type UpkeepRequest = { area: 'updates' } | { area: 'reboot' } | { area: 'restart'; units: string[] };

/** A service needrestart names, as the unit restart takes (`nginx` → `nginx.service`). */
export const unitOf = (service: string): string =>
  service.endsWith('.service') ? service : `${service}.service`;

export function useUpkeep(serverId: () => string) {
  const ctx = useShell();
  const store = useMonitorServerStore();
  const request = shallowRef<UpkeepRequest | null>(null);

  const planOpen = computed({
    get: () => request.value !== null,
    set: (value: boolean) => {
      if (!value) request.value = null;
    },
  });
  const area = computed(() => request.value?.area ?? 'updates');

  function make(): Promise<MonitorChangePlan> {
    const asked = request.value ?? { area: 'updates' };
    const server = serverId();
    if (asked.area === 'reboot') return ctx.core.monitor.reboot.plan({ serverId: server });
    if (asked.area === 'restart')
      return ctx.core.monitor.restart.plan({ serverId: server, units: asked.units });
    return ctx.core.monitor.updates.plan({ serverId: server, packages: 'security' });
  }
  function apply(plan: MonitorChangePlan): Promise<{ jobId: string }> {
    const approved = { planId: plan.planId, hash: plan.hash };
    if (plan.detail.area === 'reboot') return ctx.core.monitor.reboot.apply(approved);
    if (plan.detail.area === 'restart') return ctx.core.monitor.restart.apply(approved);
    return ctx.core.monitor.updates.apply(approved);
  }
  function onStarted(): void {
    if (request.value?.area === 'reboot') request.value = null;
    void store.refresh();
  }
  const open = (asked: UpkeepRequest): void => {
    request.value = asked;
  };

  return { request, area, planOpen, make, apply, onStarted, open };
}
