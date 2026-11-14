<script setup lang="ts">
import type { HistoryEntry } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { Copy, TextCursorInput, Trash2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';
import { formatDateTime } from '#app/shared/dates';
import { cellText } from '#app/shared/foreign-keys/cell-text';
import { ICONS } from '#app/shared/icons';

// One history entry (UI-15, board NebSnippets): a quiet line in words (a failed or cancelled run says so first, then
// the connection, the time and the figures), the SQL (two lines), its values, and its actions, which show on hover or
// focus. Actions whose command isn't registered are not passed in, so they don't render.
const props = defineProps<{
  entry: HistoryEntry;
  canOpen: boolean;
  insertMode: 'cursor' | 'newTab' | null;
}>();
const emit = defineEmits<{ open: []; insert: []; copy: []; delete: [] }>();
const { t, locale } = useI18n();

const STATUS_CLASSES = {
  ok: 'text-text-3',
  error: 'text-danger',
  cancelled: 'text-text-2',
};

const when = computed(() => formatDateTime(props.entry.executedAt));

/** At most this many of a run's values show; the rest are counted (WP 5.13, PARAM-4). */
const PARAMS_SHOWN = 5;
const paramEntries = computed(() => Object.entries(props.entry.params ?? {}));
const paramRows = computed(() =>
  paramEntries.value.slice(0, PARAMS_SHOWN).map(([name, value]) => ({
    name,
    // History keeps a secret-looking name's value as '[redacted]' (the core's rule).
    value: value === '[redacted]' ? t('history.entry.paramHidden') : visibleControls(cellText(value).text),
  })),
);
const moreParams = computed(() => Math.max(0, paramEntries.value.length - PARAMS_SHOWN));

const insertLabel = computed(() =>
  t(props.insertMode === 'cursor' ? 'history.entry.insert' : 'history.entry.insertNewTab'),
);

const figures = computed(() => {
  const number = new Intl.NumberFormat(locale.value);
  const out: string[] = [];
  const ms = props.entry.durationMs;
  out.push(
    ms < 1000
      ? t('history.duration.ms', { value: number.format(Math.round(ms)) })
      : t('history.duration.s', {
          value: new Intl.NumberFormat(locale.value, { maximumFractionDigits: 1 }).format(ms / 1000),
        }),
  );
  const { rowCount, rowsAffected } = props.entry;
  if (rowCount !== null)
    out.push(
      rowCount === 1
        ? t('history.entry.rowsOne')
        : t('history.entry.rowsMany', { count: number.format(rowCount) }),
    );
  else if (rowsAffected !== null)
    out.push(
      rowsAffected === 1
        ? t('history.entry.affectedOne')
        : t('history.entry.affectedMany', { count: number.format(rowsAffected) }),
    );
  return out.join(t('history.entry.separator'));
});
</script>

<template>
  <div
    class="group hover:bg-surface-2 border-line-faint flex h-full flex-col gap-1 border-b px-3 py-2"
    :data-testid="`history.entry.${entry.id}`"
  >
    <div class="text-text-3 flex min-w-0 items-center gap-1 text-xs">
      <span class="min-w-0 truncate">
        <span
          v-if="entry.status !== 'ok'"
          :class="STATUS_CLASSES[entry.status]"
          :data-testid="`history.entry.${entry.id}.status`"
          >{{ t(`history.status.${entry.status}`) }}{{ t('history.entry.separator') }}</span
        >{{ t('history.entry.meta', { connection: entry.connectionName, when, figures }) }}
      </span>
      <div
        class="ml-auto flex shrink-0 items-center opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
      >
        <CommonButton
          v-if="canOpen"
          size="icon"
          variant="ghost"
          class="size-6"
          :aria-label="t('history.entry.open')"
          :title="t('history.entry.open')"
          :data-testid="`history.entry.${entry.id}.open`"
          @click="emit('open')"
        >
          <component :is="ICONS.openInQueryTab" class="size-3.5" />
        </CommonButton>
        <CommonButton
          v-if="insertMode"
          size="icon"
          variant="ghost"
          class="size-6"
          :aria-label="insertLabel"
          :title="insertLabel"
          :data-testid="`history.entry.${entry.id}.insert`"
          @click="emit('insert')"
        >
          <TextCursorInput class="size-3.5" />
        </CommonButton>
        <CommonButton
          size="icon"
          variant="ghost"
          class="size-6"
          :aria-label="t('history.entry.copy')"
          :title="t('history.entry.copy')"
          :data-testid="`history.entry.${entry.id}.copy`"
          @click="emit('copy')"
        >
          <Copy class="size-3.5" />
        </CommonButton>
        <CommonButton
          size="icon"
          variant="ghost"
          class="size-6"
          :aria-label="t('history.entry.delete')"
          :title="t('history.entry.delete')"
          :data-testid="`history.entry.${entry.id}.delete`"
          @click="emit('delete')"
        >
          <Trash2 class="size-3.5" />
        </CommonButton>
      </div>
    </div>
    <!-- Rows are a fixed height (HistoryPanel): the SQL gives a line to the values when there are some. -->
    <code
      class="text-text min-w-0 font-mono text-xs break-all whitespace-pre-wrap"
      :class="paramRows.length > 0 ? 'line-clamp-1' : 'line-clamp-2'"
      :title="entry.sql"
      >{{ entry.sql }}</code
    >
    <ul
      v-if="paramRows.length > 0"
      class="text-text-2 flex min-w-0 gap-x-2 overflow-hidden font-mono text-xs whitespace-nowrap"
      :aria-label="t('history.entry.params')"
      :data-testid="`history.entry.${entry.id}.params`"
    >
      <li
        v-for="row in paramRows"
        :key="row.name"
        class="truncate"
        :data-testid="`history.entry.${entry.id}.param`"
      >
        {{ t('history.entry.param', { name: row.name, value: row.value }) }}
      </li>
      <li v-if="moreParams > 0" :data-testid="`history.entry.${entry.id}.more`">
        {{ t('history.entry.moreParams', { n: moreParams }) }}
      </li>
    </ul>
  </div>
</template>
