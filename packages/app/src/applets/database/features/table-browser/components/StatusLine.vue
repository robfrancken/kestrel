<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { formatCount, formatDuration } from '../composables/format';
import type { TableTabController } from '../stores/table-tabs';

// The status line (WP 2.2 item 1): the rows shown, the count (an estimate first, "Count exactly" on demand), how
// long the page took, and the exact SQL that ran: hover shows it, a click copies it. The SQL asks for room for its first
// words, so a footer too narrow for it puts the pager on the next line rather than squeeze the SQL away. A line too
// narrow even then (200% zoom) shortens the SQL with its ellipsis rather than cut the button off.
const props = defineProps<{ controller: TableTabController }>();
const { t } = useI18n();
const shell = useShell();

const range = computed(() => {
  const shown = props.controller.result.value?.rowCount ?? 0;
  if (shown === 0) return t('tableBrowser.status.empty');
  const first = props.controller.page.value * props.controller.pageSize.value + 1;
  return t('tableBrowser.status.range', { first: formatCount(first), last: formatCount(first + shown - 1) });
});
const count = computed(() => {
  const counted = props.controller.count.value;
  if (!counted) return '';
  return counted.exact
    ? t('tableBrowser.status.exact', { count: formatCount(counted.count) }, counted.count)
    : t('tableBrowser.status.estimate', { count: formatCount(counted.count) });
});
const elapsed = computed(() => {
  const ms = props.controller.elapsedMs.value;
  return ms === null ? '' : formatDuration(ms, t);
});

async function copySql(): Promise<void> {
  await shell.platform.clipboard.writeText(props.controller.sql.value);
  shell.toasts.show({ kind: 'success', title: t('tableBrowser.status.sqlCopied') });
}
</script>

<template>
  <div
    class="text-text-2 text-data flex min-w-0 flex-auto items-center gap-2 overflow-hidden"
    data-testid="tableBrowser.status"
  >
    <span class="shrink-0 whitespace-nowrap tabular-nums" data-testid="tableBrowser.status.range">{{
      range
    }}</span>
    <span v-if="count" class="text-text-3" aria-hidden="true">{{ t('tableBrowser.status.separator') }}</span>
    <span class="shrink-0 whitespace-nowrap tabular-nums" data-testid="tableBrowser.status.count">{{
      count
    }}</span>
    <CommonButton
      v-if="controller.count.value && !controller.count.value.exact"
      size="xs"
      variant="link"
      :disabled="controller.counting.value"
      data-testid="tableBrowser.status.countExactly"
      @click="controller.countExactly()"
    >
      {{
        controller.counting.value ? t('tableBrowser.status.counting') : t('tableBrowser.status.countExactly')
      }}
    </CommonButton>
    <span v-if="elapsed" class="text-text-3" aria-hidden="true">{{
      t('tableBrowser.status.separator')
    }}</span>
    <span class="font-mono whitespace-nowrap tabular-nums" data-testid="tableBrowser.status.elapsed">{{
      elapsed
    }}</span>
    <CommonButton
      size="xs"
      variant="ghost"
      class="text-text-3 w-24 min-w-0 shrink grow justify-start font-mono font-normal"
      :title="controller.sql.value"
      :aria-label="t('tableBrowser.status.copySql')"
      data-testid="tableBrowser.status.sql"
      @click="copySql"
    >
      <span class="truncate" translate="no">{{ controller.sql.value }}</span>
    </CommonButton>
  </div>
</template>
