<script setup lang="ts">
import {
  CommonAlertDialog,
  CommonAlertDialogCancel,
  CommonAlertDialogContent,
  CommonAlertDialogDescription,
  CommonAlertDialogFooter,
  CommonAlertDialogHeader,
  CommonAlertDialogTitle,
  CommonButton,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { visibleControls } from '#app/shared/controls';

// Using a protected connection with AI (WP 5.16 plan §3.3.1, §3.8 item 3; approval change 5): it says what is sent,
// that rows never are, and that SQL, errors and plans can still carry the connection's values, then asks for the
// connection's name (the core checks it again). `again` is Confirm again, for a connection that became protected after
// it was opted in. Focus starts on Cancel, as in every alert dialog.
const props = defineProps<{
  request: { name: string; again: boolean } | null;
  error: string | null;
  busy: boolean;
}>();
const emit = defineEmits<{ confirm: [typedName: string]; cancel: [] }>();
const { t } = useI18n();

const typed = shallowRef('');
watch(
  () => props.request,
  () => (typed.value = ''),
);
const name = computed(() => visibleControls(props.request?.name ?? ''));
const canConfirm = computed(
  () => props.request !== null && !props.busy && typed.value === props.request.name,
);

function confirm(): void {
  if (canConfirm.value) emit('confirm', typed.value);
}
</script>

<template>
  <CommonAlertDialog :open="request !== null" @update:open="(open: boolean) => !open && emit('cancel')">
    <CommonAlertDialogContent v-if="request" data-testid="ai-settings.access.dialog">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle>{{
          t(request.again ? 'ai-settings.access.againTitle' : 'ai-settings.access.title', { name })
        }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription class="text-text" data-testid="ai-settings.access.sends">{{
          t('ai-settings.access.sends', { name })
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <div class="flex flex-col gap-2 text-sm">
        <p v-if="request.again" data-testid="ai-settings.access.again">
          {{ t('ai-settings.access.again', { name }) }}
        </p>
        <p data-testid="ai-settings.access.rows">{{ t('ai-settings.access.rows') }}</p>
        <p role="note" data-testid="ai-settings.access.values">{{ t('ai-settings.access.values') }}</p>
      </div>
      <div class="grid gap-1.5">
        <p class="text-sm">{{ t('ai-settings.access.typedExplanation', { name }) }}</p>
        <CommonLabel for="ai-access-typed">{{ t('ai-settings.access.typedLabel') }}</CommonLabel>
        <CommonInput
          id="ai-access-typed"
          v-model="typed"
          size="form"
          autocomplete="off"
          spellcheck="false"
          :placeholder="name"
          :aria-invalid="error ? 'true' : undefined"
          data-testid="ai-settings.access.typedName"
          @keydown.enter.prevent="confirm()"
        />
      </div>
      <p v-if="error" class="text-destructive text-sm" role="alert" data-testid="ai-settings.access.error">
        {{ error }}
      </p>
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel data-testid="ai-settings.access.cancel" @click="emit('cancel')">{{
          t('ai-settings.access.cancel')
        }}</CommonAlertDialogCancel>
        <CommonButton
          variant="destructive"
          :disabled="!canConfirm"
          data-testid="ai-settings.access.confirm"
          @click="confirm()"
          >{{ t('ai-settings.access.confirm') }}</CommonButton
        >
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
