import type { DeployTarget } from '@suite/contracts';
import { shallowRef, watch, type ShallowRef } from 'vue';

// The Server a tab reads of its environment's several (the Logs and Environment tabs, ServerPicker.vue): the first, the
// migrate one, until the user picks another, and the first again once the one picked leaves the environment. Chosen
// before the tab's first read, so no read goes out without it.

export function useServerChoice(target: () => Pick<DeployTarget, 'servers'>): ShallowRef<string | null> {
  const serverId = shallowRef<string | null>(null);
  watch(
    () => target().servers,
    (servers) => {
      if (!servers.some((server) => server.id === serverId.value)) serverId.value = servers[0]?.id ?? null;
    },
    { immediate: true },
  );
  return serverId;
}
