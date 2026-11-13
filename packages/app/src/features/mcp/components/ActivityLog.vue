<script setup lang="ts">
import { History } from '@lucide/vue';
import type { McpActivity } from '@suite/contracts';
import {
  CommonTable,
  CommonTableBody,
  CommonTableCell,
  CommonTableHead,
  CommonTableHeader,
  CommonTableRow,
  CommonCard,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { visibleControls } from '#app/shared/controls';
import { formatDateTime } from '#app/shared/dates';

// The activity (plan §3.8 item 6, §3.9): the last 100 bridge calls, newest first. The target is a name or an id the
// core chose, never SQL or data; the agent's name is its client's own, shown as text.
defineProps<{ activity: McpActivity[] }>();
const i18n = useI18n();
const { t } = i18n;

const TONES = { ok: 'success', refused: 'warning', error: 'danger' } as const;

/** One of MCP_REASONS in words; an error code as it is. */
const reasonLabel = (reason: string | null): string =>
  reason === null ? '' : i18n.te(`mcp.reason.${reason}`) ? t(`mcp.reason.${reason}`) : reason;
</script>

<template>
  <CommonCard class="gap-2 p-4" data-testid="mcp.activity">
    <h4 class="text-text m-0 flex items-center gap-2 text-sm font-semibold">
      <History class="text-text-3 size-4 shrink-0" aria-hidden="true" />{{ t('mcp.activity.heading') }}
    </h4>
    <p class="text-text-2 text-sm">{{ t('mcp.activity.description') }}</p>
    <p v-if="activity.length === 0" class="text-text-2 text-sm" data-testid="mcp.activity.empty">
      {{ t('mcp.activity.empty') }}
    </p>
    <div v-else class="overflow-x-auto">
      <CommonTable>
        <CommonTableHeader>
          <CommonTableRow>
            <CommonTableHead>{{ t('mcp.activity.column.at') }}</CommonTableHead>
            <CommonTableHead>{{ t('mcp.activity.column.agent') }}</CommonTableHead>
            <CommonTableHead>{{ t('mcp.activity.column.tool') }}</CommonTableHead>
            <CommonTableHead>{{ t('mcp.activity.column.target') }}</CommonTableHead>
            <CommonTableHead>{{ t('mcp.activity.column.status') }}</CommonTableHead>
            <CommonTableHead>{{ t('mcp.activity.column.reason') }}</CommonTableHead>
          </CommonTableRow>
        </CommonTableHeader>
        <CommonTableBody>
          <CommonTableRow v-for="call in activity" :key="call.id" data-testid="mcp.activity.row">
            <CommonTableCell class="whitespace-nowrap">{{ formatDateTime(call.at) }}</CommonTableCell>
            <CommonTableCell>{{ visibleControls(call.agent) }}</CommonTableCell>
            <CommonTableCell class="font-mono">{{ call.tool }}</CommonTableCell>
            <CommonTableCell>{{ call.target === null ? '' : visibleControls(call.target) }}</CommonTableCell>
            <CommonTableCell>
              <StatusPill :tone="TONES[call.status]" :label="t(`mcp.status.${call.status}`)" />
            </CommonTableCell>
            <CommonTableCell>{{ reasonLabel(call.reason) }}</CommonTableCell>
          </CommonTableRow>
        </CommonTableBody>
      </CommonTable>
    </div>
  </CommonCard>
</template>
