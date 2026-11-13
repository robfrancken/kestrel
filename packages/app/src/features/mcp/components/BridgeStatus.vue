<script setup lang="ts">
import { Bot } from '@lucide/vue';
import type { McpStatus } from '@suite/contracts';
import { CommonLabel, CommonSwitch, CommonCard, CommonIconTile } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { visibleControls } from '#app/shared/controls';
import { formatDateTime } from '#app/shared/dates';

// The bridge's switch (plan §3.8 item 1): listening or off, and the agents connected now. An agent's name is what its
// client calls itself: a label, shown as text.
const props = defineProps<{ status: McpStatus }>();
defineEmits<{ 'update:enabled': [enabled: boolean] }>();
const { t } = useI18n();

const pill = computed(() => {
  if (props.status.listening) return { tone: 'success' as const, label: t('mcp.bridge.listening') };
  // On, but no socket: it failed to start, or the core is still bringing it up.
  if (props.status.enabled) return { tone: 'warning' as const, label: t('mcp.bridge.notRunning') };
  return { tone: 'neutral' as const, label: t('mcp.bridge.off') };
});
</script>

<template>
  <CommonCard class="gap-3 p-4" data-testid="mcp.bridge">
    <h4 class="sr-only">{{ t('mcp.bridge.heading') }}</h4>
    <div class="flex items-center gap-3.5">
      <CommonIconTile applet="database" :size="40"><Bot aria-hidden="true" /></CommonIconTile>
      <div class="flex min-w-0 flex-1 flex-col gap-1">
        <div class="flex flex-wrap items-center gap-2">
          <CommonLabel for="mcp-bridge-switch" class="font-semibold">{{ t('mcp.bridge.label') }}</CommonLabel>
          <span class="inline-flex" data-testid="mcp.bridge.status"
            ><StatusPill :tone="pill.tone" :label="pill.label"
          /></span>
        </div>
        <p class="text-text-2 m-0 text-xs">{{ t('mcp.bridge.description') }}</p>
      </div>
      <CommonSwitch
        id="mcp-bridge-switch"
        :model-value="status.enabled"
        data-testid="mcp.bridge.switch"
        @update:model-value="(enabled: boolean) => $emit('update:enabled', enabled)"
      />
    </div>
    <div v-if="status.enabled" class="flex flex-col gap-1">
      <h5 class="text-text-2 text-xs font-medium">{{ t('mcp.bridge.clients') }}</h5>
      <p v-if="status.clients.length === 0" class="text-text-2 text-sm" data-testid="mcp.clients.none">
        {{ t('mcp.bridge.none') }}
      </p>
      <ul v-else class="flex flex-col gap-1 text-sm" data-testid="mcp.clients">
        <li
          v-for="client in status.clients"
          :key="`${client.name}:${client.connectedAt}`"
          class="flex flex-wrap gap-x-3"
          data-testid="mcp.client"
        >
          <span class="font-medium">{{ visibleControls(client.name) }}</span>
          <span v-if="client.version" class="text-text-3">{{ visibleControls(client.version) }}</span>
          <span class="text-text-2">{{
            client.project ? visibleControls(client.project.name) : t('mcp.bridge.noProject')
          }}</span>
          <span class="text-text-3">{{
            t('mcp.bridge.since', { time: formatDateTime(client.connectedAt) })
          }}</span>
        </li>
      </ul>
    </div>
  </CommonCard>
</template>
