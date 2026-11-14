<script setup lang="ts">
import { MCP_SOURCES, type McpSource, type McpStatus } from '@suite/contracts';
import { CommonSwitch, CommonCard } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

// Also readable (plan §3.8 item 4, Q6): review findings, captured requests and deploy history, each off until turned
// on. Each says what it exposes and where it goes; findings and captured requests can carry rows and bindings from
// connections that aren't opted in (a finding's diff, a request's queries). Server observability (item 4): the
// monitor's records, behind the setting `mcp.monitor`, which stays on this computer (never synced or imported).
const props = defineProps<{ sources: McpStatus['sources']; monitor: boolean }>();
const emit = defineEmits<{
  'update:source': [source: McpSource, enabled: boolean];
  'update:monitor': [enabled: boolean];
}>();
const { t } = useI18n();

const CARRIES_ROWS: ReadonlySet<McpSource> = new Set(['findings', 'requests']);

type Row = { id: McpSource | 'monitor'; on: boolean };
const rows = computed((): Row[] => [
  ...MCP_SOURCES.map((source) => ({ id: source, on: props.sources[source] })),
  { id: 'monitor', on: props.monitor },
]);

function toggle(id: Row['id'], enabled: boolean): void {
  if (id === 'monitor') emit('update:monitor', enabled);
  else emit('update:source', id, enabled);
}
</script>

<template>
  <CommonCard class="gap-3 p-4" data-testid="mcp.sources">
    <h4 class="text-text m-0 text-sm font-semibold">
      {{ t('mcp.sources.heading') }}
    </h4>
    <div
      v-for="row in rows"
      :key="row.id"
      class="flex items-start gap-3"
      :data-setting-key="row.id === 'monitor' ? 'mcp.monitor' : undefined"
    >
      <CommonSwitch
        :id="`mcp-source-${row.id}`"
        :model-value="row.on"
        :aria-describedby="`mcp-source-${row.id}-description`"
        :data-testid="`mcp.source.${row.id}`"
        @update:model-value="(enabled: boolean) => toggle(row.id, enabled)"
      />
      <div class="flex min-w-0 flex-col gap-0.5">
        <label :for="`mcp-source-${row.id}`" class="text-sm font-medium">{{
          t(`mcp.sources.${row.id}.label`)
        }}</label>
        <p
          :id="`mcp-source-${row.id}-description`"
          class="text-text-2 text-sm"
          :data-testid="`mcp.source.${row.id}.description`"
        >
          {{ t(`mcp.sources.${row.id}.description`) }}
          <template v-if="row.id !== 'monitor' && CARRIES_ROWS.has(row.id)">{{
            t('mcp.sources.notOptedIn')
          }}</template>
          {{ t('mcp.provider') }}
        </p>
      </div>
    </div>
  </CommonCard>
</template>
