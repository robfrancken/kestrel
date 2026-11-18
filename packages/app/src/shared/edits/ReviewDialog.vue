<script setup lang="ts">
import type { SuiteError } from '@suite/contracts';
import type { EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonMoreFold,
} from '@suite/ui-kit';
import { Check, ChevronRight, Table2 } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '../components/EnvironmentBadge.vue';
import ErrorBlock from '../components/ErrorBlock.vue';
import SqlPreview from '../components/SqlPreview.vue';
import type { ChangeLine } from './describe';
import type { ReviewLabels } from './review';

// "Review & commit" (WP 2.2 item 6, SAFE-5): the exact statements edits.preview returned, read-only, then Commit or
// Discard. The owner drives it (createReview) and localizes its labels. With `changes` (UI-4b, board NebReview) it
// lists each change in words ("10482 status paid → shipped") and folds those same statements behind "Show the SQL
// that runs"; without, the statements show as they are. UI-21 (board NebReview): in words, a table tile and the title
// over chips for where they run (`labels.place`), three counts (updated, added, deleted), each change as a row (a
// `#key` chip, the column, the value before struck through in red, the value after in green), and the statement count
// beside the fold.
const props = withDefaults(
  defineProps<{
    open: boolean;
    statements: readonly string[];
    changes?: readonly ChangeLine[];
    warnings?: readonly string[];
    error?: SuiteError | null;
    dialect: SqlDialect;
    labels: ReviewLabels;
    loading?: boolean;
    busy?: boolean;
    settings?: EditorSettings;
  }>(),
  { changes: () => [], warnings: () => [], error: null, loading: false, busy: false, settings: undefined },
);
const emit = defineEmits<{ commit: []; discard: []; cancel: [] }>();
const { t } = useI18n();

const DEFAULT_SETTINGS: EditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: true,
  wordWrap: true,
  autocomplete: false,
};
const sql = computed(() => props.statements.join('\n'));
const inWords = computed(() => props.changes.length > 0);
const COUNTS = [
  { op: 'update', label: 'shell.edits.updated' },
  { op: 'insert', label: 'shell.edits.added' },
  { op: 'delete', label: 'shell.edits.deleted' },
] as const;
const counts = computed(() =>
  COUNTS.map(({ op, label }) => ({ op, label, n: props.changes.filter((line) => line.op === op).length })),
);
/** Focus starts on Keep editing, never on Undo changes: Enter right after ⌘S keeps the changes (hunt 5 F13). */
function focusKeep(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="edits.review.cancel"]')?.focus();
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => !value && emit('cancel')">
    <CommonDialogContent
      class="flex max-h-[85vh] flex-col gap-4"
      :class="inWords ? 'sm:max-w-lg' : 'sm:max-w-3xl'"
      data-testid="edits.review"
      @open-auto-focus="focusKeep"
    >
      <CommonDialogHeader v-if="inWords && labels.place" class="flex-row items-start gap-3">
        <CommonIconTile :size="40"><Table2 aria-hidden="true" /></CommonIconTile>
        <div class="flex min-w-0 flex-col gap-1.5">
          <CommonDialogTitle>{{ labels.title }}</CommonDialogTitle>
          <CommonDialogDescription class="sr-only">{{ labels.description }}</CommonDialogDescription>
          <div class="flex flex-wrap items-center gap-1.5">
            <CommonChip translate="no" data-testid="edits.review.database">{{
              labels.place.database
            }}</CommonChip>
            <EnvironmentBadge v-if="labels.place.environment" :environment="labels.place.environment" />
          </div>
        </div>
      </CommonDialogHeader>
      <CommonDialogHeader v-else>
        <CommonDialogTitle>{{ labels.title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ labels.description }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="loading" class="text-muted-foreground text-sm" data-testid="edits.review.loading">
        {{ labels.loading }}
      </p>
      <div v-else-if="inWords" class="-mx-1 flex min-h-0 flex-col gap-3 overflow-y-auto px-1">
        <div class="grid grid-cols-3 gap-2">
          <div
            v-for="count in counts"
            :key="count.op"
            class="bg-neutral-soft rounded-[10px] px-3 py-2.5"
            :data-testid="`edits.review.count.${count.op}`"
          >
            <span
              class="block text-lg leading-tight font-semibold tabular-nums"
              :class="count.n === 0 && 'text-text-3'"
              >{{ count.n }}</span
            >{{ ' ' }}<span class="text-text-2 block text-xs">{{ t(count.label) }}</span>
          </div>
        </div>
        <ul class="flex flex-col gap-1.5" data-testid="edits.review.changes">
          <li
            v-for="(line, i) in changes"
            :key="i"
            class="bg-neutral-soft/60 flex items-center gap-3 rounded-[10px] px-3 py-2"
            data-testid="edits.review.change"
          >
            <span v-if="line.op === 'insert'" class="text-text-2 shrink-0 text-xs">{{
              labels.inserted
            }}</span>
            <CommonChip v-else mono class="max-w-28 truncate" translate="no" :title="line.key">{{
              t('shell.edits.rowKey', { key: line.key })
            }}</CommonChip>
            <span class="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 break-words">
              <CommonBadge v-if="line.op === 'delete'" tone="danger" :dot="false">{{
                labels.deleted
              }}</CommonBadge>
              <template v-for="(cell, j) in line.cells" :key="cell.column">
                <span v-if="j > 0">{{ `${t('shell.edits.separator')} ` }}</span>
                <span class="text-text-2 font-mono text-xs" translate="no">{{ cell.column }}</span
                >{{ ' '
                }}<template v-if="cell.before !== null"
                  ><del
                    class="bg-danger-soft text-danger rounded-[6px] px-1.5 font-mono text-xs"
                    translate="no"
                    >{{ cell.before }}</del
                  ><span class="sr-only">{{ ` ${t('shell.edits.becomes')} ` }}</span
                  ><ChevronRight class="text-text-3 size-3.5 shrink-0" aria-hidden="true" /></template
                ><span
                  class="bg-success-soft text-success rounded-[6px] px-1.5 font-mono text-xs"
                  :translate="cell.after === null ? undefined : 'no'"
                  >{{ cell.after ?? labels.defaultValue }}</span
                >
              </template>
            </span>
          </li>
        </ul>
        <div class="flex items-start gap-2">
          <CommonMoreFold
            :label="labels.showSql ?? ''"
            class="min-w-0 flex-1"
            data-testid="edits.review.sqlFold"
          >
            <SqlPreview
              :sql="sql"
              :dialect="dialect"
              :settings="settings ?? DEFAULT_SETTINGS"
              test-id="edits.review.sql"
            />
          </CommonMoreFold>
          <CommonChip class="mt-1" data-testid="edits.review.statements">{{
            t('shell.edits.statements', { count: statements.length }, statements.length)
          }}</CommonChip>
        </div>
      </div>
      <SqlPreview
        v-else-if="statements.length > 0"
        :sql="sql"
        :dialect="dialect"
        :settings="settings ?? DEFAULT_SETTINGS"
        test-id="edits.review.sql"
      />
      <div v-if="warnings.length > 0" class="text-sm" data-testid="edits.review.warnings">
        <p class="font-medium">{{ labels.warnings }}</p>
        <ul class="list-disc pl-5">
          <li v-for="(warning, i) in warnings" :key="i">{{ warning }}</li>
        </ul>
      </div>
      <ErrorBlock v-if="error" :error="error" />
      <CommonDialogFooter>
        <CommonButton
          variant="ghost"
          class="sm:mr-auto"
          :disabled="busy"
          data-testid="edits.review.discard"
          @click="emit('discard')"
        >
          {{ labels.discard }}
        </CommonButton>
        <CommonButton
          :variant="inWords ? 'outline' : 'secondary'"
          data-testid="edits.review.cancel"
          @click="emit('cancel')"
        >
          {{ labels.cancel }}
        </CommonButton>
        <CommonButton
          :disabled="loading || busy || statements.length === 0"
          data-testid="edits.review.commit"
          @click="emit('commit')"
        >
          <Check v-if="inWords" aria-hidden="true" />
          {{ labels.commit }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
