<script setup lang="ts">
import { CommonAlert, CommonAlertDescription, CommonAlertTitle, CommonSpinner } from '@suite/ui-kit';
import { TriangleAlert } from '@lucide/vue';

import type { ApplyOutcome, PreviewState } from '../composables/apply';
import { useT } from '../composables/context';
import StatusPill from '#app/shared/components/StatusPill.vue';
import SqlView from './SqlView.vue';

// What a review shows (WP 2.4 item 3): the exact statements in a read-only editor, the engine's warnings, whether
// they run in one transaction, and, after a failed apply, how far it got and the database's own message.
defineProps<{
  preview: PreviewState | null;
  loading: boolean;
  previewError: string | null;
  failure: Extract<ApplyOutcome, { status: 'failed' }> | null;
}>();
const t = useT();
</script>

<template>
  <div class="flex min-h-0 flex-col gap-3" data-testid="structure.review.panel">
    <CommonAlert v-if="failure" variant="destructive" data-testid="structure.review.failure">
      <TriangleAlert />
      <CommonAlertTitle>{{
        failure.executed === null
          ? t('structure.review.failed')
          : failure.executed === 0
            ? t('structure.review.failedNothing')
            : t('structure.review.failedPartly', { executed: failure.executed, total: failure.total })
      }}</CommonAlertTitle>
      <CommonAlertDescription>
        <pre class="font-mono text-xs whitespace-pre-wrap">{{ failure.error.message }}</pre>
        <p v-if="failure.error.hint">{{ failure.error.hint }}</p>
      </CommonAlertDescription>
    </CommonAlert>
    <CommonAlert v-if="previewError" variant="destructive" data-testid="structure.review.error">
      <CommonAlertDescription>
        <pre class="font-mono text-xs whitespace-pre-wrap">{{ previewError }}</pre>
      </CommonAlertDescription>
    </CommonAlert>
    <div v-if="loading" class="text-text-2 flex items-center gap-2 text-sm">
      <CommonSpinner /> {{ t('structure.review.loading') }}
    </div>
    <template v-else-if="preview">
      <SqlView
        class="border-line bg-surface-1 max-h-72 !rounded-xl"
        :sql="preview.statements.map((s) => `${s};`).join('\n')"
        data-testid="structure.review.statements"
      />
      <ul
        v-if="preview.warnings.length > 0"
        class="text-warning flex flex-col gap-1 text-sm"
        data-testid="structure.review.warnings"
      >
        <li v-for="(warning, i) in preview.warnings" :key="i" class="flex items-start gap-1.5">
          <TriangleAlert class="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
          <span>{{ warning }}</span>
        </li>
      </ul>
      <p class="text-sm" data-testid="structure.review.transactional">
        <StatusPill
          :tone="preview.transactional ? 'success' : 'neutral'"
          :label="
            preview.transactional ? t('structure.review.transactional') : t('structure.review.stepByStep')
          "
        />
      </p>
      <p
        v-if="preview.confirmation?.requireTypedName"
        class="text-sm"
        data-testid="structure.review.typedName"
      >
        {{ t('structure.review.typedName', { name: preview.confirmation.connectionName }) }}
      </p>
    </template>
  </div>
</template>
