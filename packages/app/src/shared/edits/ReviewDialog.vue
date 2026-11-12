<script setup lang="ts">
import type { SuiteError } from '@suite/contracts';
import type { EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonMoreFold,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '../components/ErrorBlock.vue';
import SqlPreview from '../components/SqlPreview.vue';
import type { ChangeLine } from './describe';
import type { ReviewLabels } from './review';

// "Review & commit" (WP 2.2 item 6, SAFE-5): the exact statements edits.preview returned, read-only, then Commit or
// Discard. The owner drives it (createReview) and localizes its labels. With `changes` (UI-4b, board NebReview) it
// lists each change in words ("10482 status paid → shipped") and folds those same statements behind "Show the SQL
// that runs"; without, the statements show as they are.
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
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => !value && emit('cancel')">
    <CommonDialogContent
      class="flex max-h-[85vh] flex-col gap-4"
      :class="inWords ? 'sm:max-w-lg' : 'sm:max-w-3xl'"
      data-testid="edits.review"
    >
      <CommonDialogHeader>
        <CommonDialogTitle>{{ labels.title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ labels.description }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="loading" class="text-muted-foreground text-sm" data-testid="edits.review.loading">
        {{ labels.loading }}
      </p>
      <div v-else-if="inWords" class="-mx-1 flex min-h-0 flex-col gap-4 overflow-y-auto px-1">
        <ul data-testid="edits.review.changes">
          <li
            v-for="(line, i) in changes"
            :key="i"
            class="border-line-faint flex gap-3 border-t py-3 last:border-b"
            data-testid="edits.review.change"
          >
            <span class="text-text-2 w-16 shrink-0 truncate" translate="no" :title="line.key">{{
              line.op === 'insert' ? labels.inserted : line.key
            }}</span>
            <span class="min-w-0 flex-1 break-words">
              <span v-if="line.op === 'delete'">{{ labels.deleted }}</span>
              <template v-for="(cell, j) in line.cells" :key="cell.column">
                <span v-if="j > 0">{{ `${t('shell.edits.separator')} ` }}</span>
                <span translate="no">{{ cell.column }}</span
                >{{ ' '
                }}<template v-if="cell.before !== null"
                  ><del class="text-text-3" translate="no">{{ cell.before }}</del
                  ><span>{{ ` ${t('shell.edits.becomes')} ` }}</span></template
                ><span :translate="cell.after === null ? undefined : 'no'">{{
                  cell.after ?? labels.defaultValue
                }}</span>
              </template>
            </span>
          </li>
        </ul>
        <CommonMoreFold :label="labels.showSql ?? ''" data-testid="edits.review.sqlFold">
          <SqlPreview
            :sql="sql"
            :dialect="dialect"
            :settings="settings ?? DEFAULT_SETTINGS"
            test-id="edits.review.sql"
          />
        </CommonMoreFold>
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
        <CommonButton variant="secondary" data-testid="edits.review.cancel" @click="emit('cancel')">
          {{ labels.cancel }}
        </CommonButton>
        <CommonButton
          :disabled="loading || busy || statements.length === 0"
          data-testid="edits.review.commit"
          @click="emit('commit')"
        >
          {{ labels.commit }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
