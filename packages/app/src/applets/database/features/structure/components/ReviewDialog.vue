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
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue';

import { createStructureApply, type ApplyOutcome, type PreviewState } from '../composables/apply';
import { useFeature, useT } from '../composables/context';
import ReviewPanel from './ReviewPanel.vue';

// "Review changes" (WP 2.4 item 3): structure.preview of the staged operation, then Apply with the preview's token.
// Editing is impossible while it is open, and a new review is needed after any edit (the operation is compared).
const props = withDefaults(
  defineProps<{
    op: StructureOperation;
    target: { connectionId: string; database: string | null };
    title: string;
    destructive?: boolean;
    /** Why the operation is incomplete (no name yet), or null when it's complete: nothing is previewed till then. */
    blocked?: string | null;
    /** The apply button's label; default "Apply N statements". */
    confirmLabel?: string;
  }>(),
  { destructive: false, blocked: null, confirmLabel: '' },
);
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
// UI clarity: why Apply is disabled, or null when it isn't (or while the spinner says the SQL is being generated).
const applyBlocked = computed(() => {
  if (props.blocked !== null) return props.blocked;
  if (loading.value) return null;
  if (previewError.value !== null) return t('structure.review.blocked.previewFailed');
  if (busy.value) return t('structure.review.blocked.busy');
  if (count.value === 0) return t('structure.review.blocked.empty');
  if (!review.isCurrent(props.op)) return t('structure.review.blocked.stale');
  return null;
});
// Apply is off in these states. A failed preview gives a reason but leaves Apply as it was, so the reason only
// shows while Apply is off.
const applyOff = computed(
  () =>
    props.blocked !== null || loading.value || busy.value || count.value === 0 || !review.isCurrent(props.op),
);

async function load(): Promise<void> {
  if (props.blocked !== null) {
    review.reset();
    shown.value = null;
    loading.value = false;
    return;
  }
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

/** While executionConfirm shows (in the shell's own dialog layer), this dialog steps aside. */
const confirming = shallowRef(false);

async function apply(): Promise<void> {
  busy.value = true;
  failure.value = null;
  try {
    confirming.value = review.state.value?.confirmation?.requireTypedName === true;
    const outcome = await review.apply(props.op).finally(() => (confirming.value = false));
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

// Options change the operation: preview it again (debounced), so what's shown is always what would run.
let timer: ReturnType<typeof setTimeout> | null = null;
watch(
  () => [JSON.stringify(props.op), props.blocked === null],
  () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void load(), 150);
  },
);
onMounted(() => void load());
onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <CommonDialog :open="!confirming" @update:open="(open: boolean) => !open && !confirming && emit('close')">
    <CommonDialogContent class="flex max-h-[85vh] flex-col gap-3 sm:max-w-3xl" data-testid="structure.review">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ title }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('structure.review.description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <slot />
      <ReviewPanel :preview="shown" :loading="loading" :preview-error="previewError" :failure="failure" />
      <p
        v-if="!failure && applyBlocked"
        class="text-text-2 text-xs"
        data-testid="structure.review.disabledReason"
      >
        {{ applyBlocked }}
      </p>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="structure.review.cancel" @click="emit('close')">
          {{ failure ? t('structure.review.close') : t('structure.review.cancel') }}
        </CommonButton>
        <CommonButton
          v-if="!failure"
          :variant="destructive ? 'destructive' : 'default'"
          :disabled="applyOff"
          :disabled-reason="applyOff ? applyBlocked : null"
          data-testid="structure.review.apply"
          @click="apply"
        >
          {{
            confirmLabel ||
            (count === 1 ? t('structure.review.applyOne') : t('structure.review.apply', { count }))
          }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
