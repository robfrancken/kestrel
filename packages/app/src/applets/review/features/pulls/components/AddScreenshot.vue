<script setup lang="ts">
import { ImagePlus } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { EVIDENCE_ACCEPT } from '../composables/evidence';

// Add screenshot… on a step row (review Phase 2 plan §3.4, "UI"): a file input for the three types the core keeps. The
// renderer reads the picked files' bytes, never their paths.
defineProps<{ stepId: string; title: string }>();
const emit = defineEmits<{ add: [files: File[]] }>();
const { t } = useI18n();
const input = useTemplateRef<HTMLInputElement>('input');

function picked(): void {
  const files = [...(input.value?.files ?? [])];
  // The same file can be picked again.
  if (input.value) input.value.value = '';
  if (files.length > 0) emit('add', files);
}
</script>

<template>
  <CommonButton
    variant="ghost"
    size="icon-xs"
    v-bind="$attrs"
    :aria-label="t('review.evidence.addLabel', { title })"
    :title="t('review.evidence.addLabel', { title })"
    :data-testid="`review.step.${stepId}.evidence.add`"
    @click="input?.click()"
  >
    <ImagePlus class="size-3.5" aria-hidden="true" />
  </CommonButton>
  <input
    ref="input"
    type="file"
    class="hidden"
    multiple
    :accept="EVIDENCE_ACCEPT"
    tabindex="-1"
    :aria-label="t('review.evidence.addLabel', { title })"
    :data-testid="`review.step.${stepId}.evidence.file`"
    @change="picked"
  />
</template>
