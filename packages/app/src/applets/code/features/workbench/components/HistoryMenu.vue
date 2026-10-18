<script setup lang="ts">
import { History } from '@lucide/vue';
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuLabel,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { formatDuration } from '../composables/format';
import type { RunRecord } from '../stores/runs';

// The scratchpad's last runs (run-code design §4 "Run history"): time, outcome and duration; choosing one shows its
// output, read-only.
defineProps<{ runs: readonly RunRecord[] }>();
const emit = defineEmits<{ select: [runId: string] }>();
const { t } = useI18n();
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });
</script>

<template>
  <CommonDropdownMenu>
    <CommonDropdownMenuTrigger as-child>
      <CommonButton
        variant="ghost"
        size="sm"
        class="text-text-2 h-[30px]"
        :disabled="runs.length === 0"
        :aria-label="t('code.history.label')"
        :title="t('code.history.label')"
        data-testid="code.toolbar.history"
      >
        <History class="size-4" aria-hidden="true" />
        <span class="@max-2xl:sr-only">{{ t('code.history.label') }}</span>
      </CommonButton>
    </CommonDropdownMenuTrigger>
    <CommonDropdownMenuContent align="end" class="min-w-64">
      <CommonDropdownMenuLabel class="text-text-3 text-xs font-medium">{{
        t('code.history.title', { count: runs.length })
      }}</CommonDropdownMenuLabel>
      <CommonDropdownMenuItem
        v-for="run in runs"
        :key="run.runId"
        class="tabular-nums"
        :data-testid="`code.history.${run.runId}`"
        @select="emit('select', run.runId)"
      >
        <span class="text-text-2 font-mono text-xs">{{ time.format(run.startedAt) }}</span>
        <span class="flex-1">{{ run.finished ? t(`code.outcome.${run.finished.outcome}`) : '' }}</span>
        <span class="text-text-3 font-mono text-xs">{{
          run.finished ? formatDuration(run.finished.durationMs) : ''
        }}</span>
      </CommonDropdownMenuItem>
    </CommonDropdownMenuContent>
  </CommonDropdownMenu>
</template>
