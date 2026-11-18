<script setup lang="ts">
import { REVIEW_ROLES, type ReviewRole } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

// Whose steps a session keeps (review Phase 3 plan §3.2.3, PR 11, REVIEW-21): QA, Design or Product, as a group of
// pressed buttons. The start card picks the next session's; on a session, another mode starts it over in that one.
defineProps<{ modelValue: ReviewRole; disabled?: boolean }>();
const emit = defineEmits<{ 'update:modelValue': [mode: ReviewRole] }>();
const { t } = useI18n();
</script>

<template>
  <div
    class="flex items-center gap-1"
    role="group"
    :aria-label="t('review.mode.label')"
    data-testid="review.session.mode"
  >
    <span class="text-text-2 pr-1 text-xs">{{ t('review.mode.label') }}</span>
    <CommonButton
      v-for="mode in REVIEW_ROLES"
      :key="mode"
      :variant="modelValue === mode ? 'secondary' : 'ghost'"
      size="xs"
      :disabled-reason="disabled ? t('review.why.superseded') : undefined"
      :aria-pressed="modelValue === mode"
      :title="disabled ? undefined : t(`review.mode.hint.${mode}`)"
      :data-testid="`review.session.mode.${mode}`"
      @click="modelValue !== mode && emit('update:modelValue', mode)"
      >{{ t(`review.mode.${mode}`) }}</CommonButton
    >
  </div>
</template>
