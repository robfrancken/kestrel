<script setup lang="ts">
import type { MonitoredServer, MonitorWatcher } from '@suite/contracts';
import { CommonButton, CommonCard } from '@suite/ui-kit';
import { onMounted, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import WatcherSheet from '#app/applets/monitor/shared/WatcherSheet.vue';
import { useShell } from '#app/shell/use-shell';

// Settings → {applet.monitor} → Alert channels (monitor applet design §4.10, §5.4; MON-35, MON-36): per watched server,
// whether its watcher is installed and which channels are set, in words; Manage… opens the server's watcher sheet,
// where channels are set write-only and the watcher is installed, updated or removed as a plan behind the confirm gate.
// No address is ever shown: the core never sends one back.
const { t } = useI18n();
const ctx = useShell();

const servers = shallowRef<MonitoredServer[]>([]);
const watchers = shallowRef<Record<string, MonitorWatcher | null>>({});
const managing = shallowRef<MonitoredServer | null>(null);
const sheetOpen = shallowRef(false);

async function load(): Promise<void> {
  const list = await ctx.core.monitor.servers.list({}).catch(() => null);
  servers.value = list?.watched ?? [];
  const read = await Promise.all(
    servers.value.map((server) =>
      ctx.core.monitor.watcher.get({ serverId: server.serverId }).catch(() => null),
    ),
  );
  watchers.value = Object.fromEntries(servers.value.map((server, i) => [server.serverId, read[i] ?? null]));
}
onMounted(() => void load());

function summary(watcher: MonitorWatcher | null | undefined): string {
  if (!watcher) return t('monitor.settings.channelsUnknown');
  const set = (['webhook', 'email'] as const).filter((channel) => watcher.channels[channel].set);
  const channels =
    set.length === 0
      ? t('monitor.settings.channelsNone')
      : set.map((channel) => t(`monitor.watcher.${channel}`)).join(', ');
  return t(watcher.installed ? 'monitor.settings.watcherOn' : 'monitor.settings.watcherOff', { channels });
}
function manage(server: MonitoredServer): void {
  managing.value = server;
  sheetOpen.value = true;
}
function onSheet(open: boolean): void {
  sheetOpen.value = open;
  if (!open) void load();
}
</script>

<template>
  <CommonCard class="gap-0 px-4 py-1" data-testid="monitor.settings.channels">
    <p
      v-if="servers.length === 0"
      class="text-text-2 m-0 py-3 text-sm"
      data-testid="monitor.settings.channels.none"
    >
      {{ t('monitor.settings.channelsNoServers') }}
    </p>
    <div
      v-for="server in servers"
      :key="server.serverId"
      class="border-line-faint flex items-center justify-between gap-4 border-b py-3 last:border-b-0"
      :data-testid="`monitor.settings.channels.${server.serverId}`"
    >
      <span class="flex min-w-0 flex-col">
        <span class="text-text truncate text-sm font-medium" translate="no">{{ server.name }}</span>
        <span class="text-text-2 text-xs">{{ summary(watchers[server.serverId]) }}</span>
      </span>
      <CommonButton
        variant="secondary"
        size="sm"
        :data-testid="`monitor.settings.channels.${server.serverId}.manage`"
        @click="manage(server)"
        >{{ t('monitor.settings.manage') }}</CommonButton
      >
    </div>
    <WatcherSheet
      v-if="managing"
      :open="sheetOpen"
      :server-id="managing.serverId"
      :server-name="managing.name"
      @update:open="onSheet"
    />
  </CommonCard>
</template>
