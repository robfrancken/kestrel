<script setup lang="ts">
import { Eye } from '@lucide/vue';
import { MCP_SOURCES, type McpSource, type McpStatus } from '@suite/contracts';
import { CommonSwitch, CommonCard } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Also readable (plan §3.8 item 4, Q6): review findings, captured requests and deploy history, each off until turned
// on. Each says what it exposes and where it goes; findings and captured requests can carry rows and bindings from
// connections that aren't opted in (a finding's diff, a request's queries).
defineProps<{ sources: McpStatus['sources'] }>();
defineEmits<{ 'update:source': [source: McpSource, enabled: boolean] }>();
const { t } = useI18n();

const CARRIES_ROWS: ReadonlySet<McpSource> = new Set(['findings', 'requests']);
</script>

<template>
  <CommonCard class="gap-3 p-4" data-testid="mcp.sources">
    <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
      <Eye class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('mcp.sources.heading') }}
    </h4>
    <div v-for="source in MCP_SOURCES" :key="source" class="flex items-start gap-3">
      <CommonSwitch
        :id="`mcp-source-${source}`"
        :model-value="sources[source]"
        :aria-describedby="`mcp-source-${source}-description`"
        :data-testid="`mcp.source.${source}`"
        @update:model-value="(enabled: boolean) => $emit('update:source', source, enabled)"
      />
      <div class="flex min-w-0 flex-col gap-0.5">
        <label :for="`mcp-source-${source}`" class="text-sm font-medium">{{
          t(`mcp.sources.${source}.label`)
        }}</label>
        <p
          :id="`mcp-source-${source}-description`"
          class="text-text-2 text-sm"
          :data-testid="`mcp.source.${source}.description`"
        >
          {{ t(`mcp.sources.${source}.description`) }}
          <template v-if="CARRIES_ROWS.has(source)">{{ t('mcp.sources.notOptedIn') }}</template>
          {{ t('mcp.provider') }}
        </p>
      </div>
    </div>
  </CommonCard>
</template>
