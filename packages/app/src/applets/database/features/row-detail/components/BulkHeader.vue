<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { MAX_SELECTED_ROWS } from '#app/shared/edits';
import type { ActiveRowBulk } from '#app/shell/types';

// Bulk mode's header (database 1.x §4.1, DATA-14): how many rows the fields edit, how many marked for deletion are
// left out, and, over the limit, that nothing can be edited until fewer rows are selected.
const props = defineProps<{ bulk: ActiveRowBulk }>();
const { t } = useI18n();
const format = (n: number): string => new Intl.NumberFormat().format(n);

const rows = computed(() => props.bulk.rows.length);
const deleted = computed(() => props.bulk.skipped.deleted);
const over = computed(() => props.bulk.skipped.overLimit > 0);
const selected = computed(() => rows.value + deleted.value + props.bulk.skipped.overLimit);
</script>

<template>
  <div class="flex flex-col gap-1 border-line border-b px-3 py-2 text-xs" data-testid="rowDetail.bulk.header">
    <div class="flex flex-wrap items-baseline gap-x-2">
      <span class="font-medium" data-testid="rowDetail.bulk.count">
        {{
          over
            ? t('rowDetail.bulk.selected', { count: format(selected) }, selected)
            : t('rowDetail.bulk.count', { count: format(rows) }, rows)
        }}
      </span>
      <span v-if="deleted > 0 && !over" class="text-text-2" data-testid="rowDetail.bulk.deleted">
        {{ t('rowDetail.bulk.deleted', { count: format(deleted) }, deleted) }}
      </span>
    </div>
    <p v-if="over" class="text-text-2" role="status" data-testid="rowDetail.bulk.overLimit">
      {{ t('rowDetail.bulk.overLimit', { max: format(MAX_SELECTED_ROWS) }) }}
    </p>
  </div>
</template>
