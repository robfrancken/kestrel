<script setup lang="ts">
import type { FtError } from '@suite/contracts';
import { SqlEditor, type EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed } from 'vue';

import ErrorBlock from '../components/ErrorBlock.vue';
import type { ReviewLabels } from './review';

// "Review & commit" (WP 2.2 item 6, SAFE-5): the exact statements edits.preview returned, read-only, then Commit or
// Discard. The owner drives it (createReview) and localizes its labels.
const props = withDefaults(
  defineProps<{
    open: boolean;
    statements: readonly string[];
    warnings?: readonly string[];
    error?: FtError | null;
    dialect: SqlDialect;
    labels: ReviewLabels;
    loading?: boolean;
    busy?: boolean;
    settings?: EditorSettings;
  }>(),
  { warnings: () => [], error: null, loading: false, busy: false, settings: undefined },
);
const emit = defineEmits<{ commit: []; discard: []; cancel: [] }>();

const DEFAULT_SETTINGS: EditorSettings = {
  fontFamily: '',
  fontSize: 13,
  tabSize: 2,
  lineNumbers: true,
  wordWrap: true,
  autocomplete: false,
};
const sql = computed(() => props.statements.join('\n'));
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => !value && emit('cancel')">
    <CommonDialogContent class="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl" data-testid="edits.review">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ labels.title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ labels.description }}</CommonDialogDescription>
      </CommonDialogHeader>
      <p v-if="loading" class="text-muted-foreground text-sm" data-testid="edits.review.loading">
        {{ labels.loading }}
      </p>
      <div
        v-else-if="statements.length > 0"
        class="min-h-0 overflow-auto rounded-md border"
        data-testid="edits.review.sql"
      >
        <SqlEditor :model-value="sql" :dialect="dialect" :settings="settings ?? DEFAULT_SETTINGS" read-only />
      </div>
      <div v-if="warnings.length > 0" class="text-sm" data-testid="edits.review.warnings">
        <p class="font-medium">{{ labels.warnings }}</p>
        <ul class="list-disc pl-5">
          <li v-for="(warning, i) in warnings" :key="i">{{ warning }}</li>
        </ul>
      </div>
      <ErrorBlock v-if="error" :error="error" />
      <CommonDialogFooter>
        <CommonButton variant="ghost" data-testid="edits.review.cancel" @click="emit('cancel')">
          {{ labels.cancel }}
        </CommonButton>
        <CommonButton
          variant="outline"
          :disabled="busy"
          data-testid="edits.review.discard"
          @click="emit('discard')"
        >
          {{ labels.discard }}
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
