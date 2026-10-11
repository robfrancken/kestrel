<script setup lang="ts">
import type { StructureOperation } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, onMounted, shallowRef } from 'vue';

import { createStructureApply, type ApplyOutcome, type PreviewState } from '../composables/apply';
import { useFeature, useT } from '../composables/context';
import ReviewPanel from './ReviewPanel.vue';

// "Review changes" (WP 2.4 item 3): structure.preview of the staged operation, then Apply with the preview's token.
// Editing is impossible while it is open, and a new review is needed after any edit (the operation is compared).
const props = defineProps<{
  op: StructureOperation;
  target: { connectionId: string; database: string | null };
  title: string;
  destructive?: boolean;
}>();
const emit = defineEmits<{
  close: [];
  applied: [executed: number];
  /** An apply failed; `executed` statements stayed applied (null when unknown). */
  failed: [executed: number | null];
}>();
const feature = useFeature();
const t = useT();

const review = createStructureApply(feature, props.target);
const loading = shallowRef(true);
const busy = shallowRef(false);
const previewError = shallowRef<string | null>(null);
const failure = shallowRef<Extract<ApplyOutcome, { status: 'failed' }> | null>(null);

/** The last preview, still shown after a failed apply spent its token. */
const shown = shallowRef<PreviewState | null>(null);
const count = computed(() => review.state.value?.statements.length ?? 0);

async function load(): Promise<void> {
  loading.value = true;
  previewError.value = null;
  try {
    shown.value = await review.preview(props.op);
  } catch (cause) {
    previewError.value = cause instanceof Error ? cause.message : String(cause);
  } finally {
    loading.value = false;
  }
}

async function apply(): Promise<void> {
  busy.value = true;
  failure.value = null;
  try {
    const outcome = await review.apply(props.op);
    if (outcome.status === 'applied') emit('applied', outcome.executed);
    else if (outcome.status === 'stale') await load();
    else if (outcome.status === 'failed') {
      failure.value = outcome;
      emit('failed', outcome.executed);
    }
  } finally {
    busy.value = false;
  }
}

onMounted(() => void load());
</script>

<template>
  <CommonDialog :open="true" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl" data-testid="structure.review">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('structure.review.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <slot />
      <ReviewPanel :preview="shown" :loading="loading" :preview-error="previewError" :failure="failure" />
      <CommonDialogFooter>
        <CommonButton variant="ghost" data-testid="structure.review.cancel" @click="emit('close')">
          {{ failure ? t('structure.review.close') : t('structure.review.cancel') }}
        </CommonButton>
        <CommonButton
          v-if="!failure"
          :variant="destructive ? 'destructive' : 'default'"
          :disabled="loading || busy || count === 0"
          data-testid="structure.review.apply"
          @click="apply"
        >
          {{ count === 1 ? t('structure.review.applyOne') : t('structure.review.apply', { count }) }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
