<script setup lang="ts">
import { CommonBadge, CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { ResultEditing } from './use-result-editing';

// An editable result's actions in its header bar (WP 3.1): add and delete rows, the pending-changes badge, review &
// commit, Fix this through the app (workflow #4) and discard.
const props = defineProps<{ editing: ResultEditing; resultId: string }>();
const { t } = useI18n();
const pending = computed(() => props.editing.edits.pending.value);
const id = (name: string): string => `query.result.${props.resultId}.edits.${name}`;
// UI clarity: why Delete rows is disabled, or null when it isn't.
const deleteBlocked = computed(() => {
  const selection = props.editing.selection.value;
  return selection.active === null && selection.ranges.length === 0 ? t('query.edits.deleteNone') : null;
});
</script>

<template>
  <div class="flex items-center gap-1" :data-testid="id('bar')">
    <CommonButton variant="ghost" class="h-6 text-xs" :data-testid="id('addRow')" @click="editing.addRow()">
      {{ t('query.edits.addRow') }}
    </CommonButton>
    <CommonButton
      variant="ghost"
      class="h-6 text-xs"
      :disabled-reason="deleteBlocked"
      :data-testid="id('delete')"
      @click="editing.deleteSelected()"
    >
      {{ t('query.edits.delete') }}
    </CommonButton>
    <template v-if="pending > 0">
      <CommonBadge variant="secondary" class="tabular-nums" :data-testid="id('pending')">
        {{ t('query.edits.pending', { count: pending }, pending) }}
      </CommonBadge>
      <CommonButton class="h-6 text-xs" :data-testid="id('review')" @click="editing.review.start()">
        {{ t('query.edits.review') }}
        <ShortcutHint command-id="query.commitEdits" aria-hidden="true" />
      </CommonButton>
      <CommonButton
        v-if="editing.fix.value"
        variant="ghost"
        class="h-6 text-xs"
        :disabled-reason="editing.fix.value.reason"
        :data-testid="id('fixThroughApp')"
        @click="editing.fix.value.run()"
      >
        {{ t('database.throughApp.fix') }}
      </CommonButton>
      <CommonButton
        variant="ghost"
        class="h-6 text-xs"
        :data-testid="id('discard')"
        @click="editing.confirmDiscard()"
      >
        {{ t('query.edits.discard', { count: pending }, pending) }}
      </CommonButton>
    </template>
  </div>
</template>
