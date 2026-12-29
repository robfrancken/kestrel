<script setup lang="ts">
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useBucketsStore } from '../stores/buckets';

// Empty or remove a bucket (B8, WP 13.25): either deletes what is in it for good, so the button waits until the
// bucket's name is typed, and the core then asks its destructive rung. Remove takes the bucket with everything in it.
const { t } = useI18n();
const store = useBucketsStore();
const typed = shallowRef('');
watch(
  () => store.dropping,
  () => (typed.value = ''),
);

const asked = computed(() => store.dropping);
const verb = computed(() => (asked.value?.remove === true ? 'remove' : 'empty'));
const busy = computed(() => asked.value !== null && store.busy.has(asked.value.id));
const why = computed(() => {
  const shown = asked.value;
  if (shown === null) return undefined;
  if (typed.value !== shown.name) return t('sites.native.buckets.dialog.why', { name: shown.name });
  return busy.value ? t('sites.native.why.busy') : undefined;
});

function submit(): void {
  if (why.value === undefined) void store.drop(typed.value);
}
</script>

<template>
  <CommonDialog :open="asked !== null" @update:open="(open: boolean) => !open && (store.dropping = null)">
    <CommonDialogContent v-if="asked" class="sm:max-w-md" data-testid="sites.native.buckets.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t(`sites.native.buckets.dialog.${verb}Title`, { name: asked.name })
        }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          t(`sites.native.buckets.dialog.${verb}Description`)
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-1.5" @submit.prevent="submit">
        <CommonLabel for="sites-native-bucket-typed">{{
          t('sites.native.buckets.dialog.typed', { name: asked.name })
        }}</CommonLabel>
        <CommonInput
          id="sites-native-bucket-typed"
          v-model="typed"
          size="form"
          autocomplete="off"
          spellcheck="false"
          maxlength="63"
          class="font-mono"
          data-testid="sites.native.buckets.dialog.typed"
        />
      </form>
      <CommonDialogFooter>
        <CommonButton
          variant="secondary"
          data-testid="sites.native.buckets.dialog.cancel"
          @click="store.dropping = null"
          >{{ t('sites.native.buckets.dialog.cancel') }}</CommonButton
        >
        <CommonButton
          variant="destructive"
          :disabled-reason="why"
          data-testid="sites.native.buckets.dialog.confirm"
          @click="submit"
          >{{ t(`sites.native.buckets.dialog.${verb}`) }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
