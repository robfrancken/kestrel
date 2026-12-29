<script setup lang="ts">
import { Copy } from '@lucide/vue';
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
import { useI18n } from 'vue-i18n';

import { imageWorkflow } from '../composables/image-workflow';
import { useReviewStore } from '../stores/review';

// Copy workflow (review Phase 3 plan §3.5): the CI workflow that builds each pull request head's image and records it
// for Run image, as text with Copy, as the recommended ruleset is. {brand} never commits it.

const open = defineModel<boolean>('open', { required: true });
const { t } = useI18n();
const store = useReviewStore();
const text = computed(() => imageWorkflow(store.hostKind));
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="max-w-2xl" data-testid="review.image.workflow">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.image.workflow.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t(`review.image.workflow.intro.${store.hostKind}`)
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <pre
        tabindex="0"
        role="region"
        :aria-label="t('review.image.workflow.textLabel')"
        class="bg-surface-2 text-text max-h-80 overflow-auto rounded-md px-3 py-2 font-mono text-xs whitespace-pre"
        data-testid="review.image.workflow.text"
        >{{ text }}</pre>
      <!-- Close first, Copy (the main action) last, as every dialog's footer (the dialogs sweep). -->
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="review.image.workflow.close" @click="open = false">
          {{ t('review.image.workflow.close') }}
        </CommonButton>
        <CommonButton
          data-testid="review.image.workflow.copy"
          @click="store.copy(text, 'review.image.workflow.copied', 'review.error.copyWorkflow')"
        >
          <Copy class="size-3.5" aria-hidden="true" />{{ t('review.image.workflow.copy') }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
