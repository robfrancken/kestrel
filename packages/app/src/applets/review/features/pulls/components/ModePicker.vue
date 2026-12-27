<script setup lang="ts">
import { REVIEW_ROLES, type ReviewRole } from '@suite/contracts';
import { CommonSegmented } from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

// Whose steps a session keeps (review Phase 3 plan §3.2.3, PR 11, REVIEW-21): QA, Design or Product, as a segmented
// control like every other single choice (UI polish 2026-12-24). The start card picks the next session's; on a session,
// another mode starts it over in that one, so the choice shows only once the parent takes it.
const props = defineProps<{ modelValue: ReviewRole; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [mode: ReviewRole] }>();
const { t } = useI18n();
const labelId = useId();
const options = computed(() =>
  REVIEW_ROLES.map((mode) => ({ value: mode, label: t(`review.mode.${mode}`) })),
);

function choose(mode: string): void {
  if (mode !== props.modelValue) emit('update:modelValue', mode as ReviewRole);
}
</script>

<template>
  <div class="flex items-center gap-2">
    <span :id="labelId" class="text-text-2 text-xs">{{ t('review.mode.label') }}</span>
    <CommonSegmented
      :model-value="modelValue"
      :options="options"
      :aria-labelledby="labelId"
      :disabled="disabled"
      :title="disabled ? t('review.why.superseded') : undefined"
      data-testid="review.session.mode"
      @update:model-value="choose"
    />
  </div>
</template>
