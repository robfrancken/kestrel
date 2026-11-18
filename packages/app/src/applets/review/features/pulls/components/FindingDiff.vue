<script setup lang="ts">
import type { ReviewFinding } from '@suite/contracts';
import { Database } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { diffTableText } from '../composables/findings';
import { OPEN_DIFF, useFindingsStore } from '../stores/findings';
import { useReviewStore } from '../stores/review';

// A finding's step diff (capture and snapshot design §14; WP 14.14b): each changed table with its inserted, updated
// and deleted rows as text (secret columns read [redacted]), what was left out, and Open in {applet.database}, which
// opens the diff in its diff view. Without a diff, why there is none.
defineProps<{ finding: ReviewFinding }>();
const { t } = useI18n();
const findings = useFindingsStore();
const review = useReviewStore();
</script>

<template>
  <section class="grid gap-2" data-testid="review.finding.diff">
    <div class="flex items-center gap-2">
      <h4 class="text-text-2 min-w-0 flex-1 text-xs font-medium">{{ t('review.finding.diff.heading') }}</h4>
      <CommonButton
        v-if="finding.diff && review.hasCommand(OPEN_DIFF)"
        size="xs"
        variant="ghost"
        data-testid="review.finding.diff.open"
        @click="findings.openDiff()"
      >
        <Database class="size-3" aria-hidden="true" />
        {{ t('review.finding.diff.open') }}
      </CommonButton>
    </div>
    <p v-if="!finding.diff" class="text-text-3 text-xs" data-testid="review.finding.diff.state">
      {{ t(`review.finding.diff.state.${finding.diffState}`) }}
    </p>
    <template v-else>
      <p v-if="finding.diff.tables.length === 0" class="text-text-3 text-xs">
        {{ t('review.finding.diff.none') }}
      </p>
      <div
        v-for="table in finding.diff.tables"
        :key="table.name"
        class="grid gap-1"
        :data-testid="`review.finding.diff.table.${table.name}`"
      >
        <p class="text-text font-mono text-xs">{{ table.name }}</p>
        <pre
          class="bg-surface-2 text-text-2 max-h-40 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
          tabindex="0"
          :aria-label="t('review.finding.diff.table', { name: table.name })"
          v-text="diffTableText(table, t)"
        />
      </div>
      <p v-if="finding.diff.omittedTables > 0" class="text-text-3 text-xs">
        {{
          t(
            'review.finding.diff.omittedTables',
            { n: finding.diff.omittedTables },
            finding.diff.omittedTables,
          )
        }}
      </p>
    </template>
  </section>
</template>
