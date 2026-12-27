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
import type { OptInRequest } from '../composables/connections';

// Letting agents read a connection (plan §3.8 item 3, §3.4.2): every opt-in says where the data goes. A protected
// connection adds the trifecta warning and the read-only-user advice, and needs its name typed (the core checks the
// name again); one that runs a pre-connect command says agents never start it. `again` is Confirm again, for a
// connection that became protected after it was opted in (§3.1.4). Focus starts on Cancel, as in every alert dialog.
const props = defineProps<{ request: OptInRequest | null; error: string | null; busy: boolean }>();
const emit = defineEmits<{ confirm: [typedName: string]; cancel: [] }>();
const { t } = useI18n();

const typed = shallowRef('');
watch(
  () => props.request,
  () => (typed.value = ''),
);
const name = computed(() => visibleControls(props.request?.name ?? ''));
const canConfirm = computed(
  () => props.request !== null && !props.busy && (!props.request.typed || typed.value === props.request.name),
);

function confirm(): void {
  if (canConfirm.value) emit('confirm', typed.value);
}
</script>

<template>
  <CommonAlertDialog :open="request !== null" @update:open="(open: boolean) => !open && emit('cancel')">
    <CommonAlertDialogContent v-if="request" data-testid="mcp.optIn.dialog">
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle data-testid="mcp.optIn.title">{{
          t(request.again ? 'mcp.optIn.againTitle' : 'mcp.optIn.title', { name })
        }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription class="text-text-2" data-testid="mcp.optIn.provider">{{
          t('mcp.provider')
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <div class="flex flex-col gap-2 text-sm">
        <p v-if="request.again" data-testid="mcp.optIn.again">{{ t('mcp.optIn.again', { name }) }}</p>
        <p data-testid="mcp.optIn.readOnly">{{ t('mcp.optIn.readOnly') }}</p>
        <template v-if="request.typed">
          <p role="note" data-testid="mcp.optIn.trifecta">{{ t('mcp.optIn.trifecta') }}</p>
          <p data-testid="mcp.optIn.readOnlyUser">{{ t('mcp.optIn.readOnlyUser') }}</p>
        </template>
        <p v-if="request.preConnect" data-testid="mcp.optIn.preConnect">{{ t('mcp.optIn.preConnect') }}</p>
      </div>
      <div v-if="request.typed" class="grid gap-1.5">
        <p class="text-sm" data-testid="mcp.optIn.typedExplanation">
          {{ t('mcp.optIn.typedExplanation', { name }) }}
        </p>
        <CommonLabel for="mcp-opt-in-typed">{{ t('mcp.optIn.typedLabel') }}</CommonLabel>
        <CommonInput
          id="mcp-opt-in-typed"
          v-model="typed"
          size="form"
          autocomplete="off"
          spellcheck="false"
          :placeholder="name"
          :aria-invalid="error ? 'true' : undefined"
          data-testid="mcp.optIn.typedName"
          @keydown.enter.prevent="confirm()"
        />
      </div>
      <p v-if="error" class="text-destructive text-sm" role="alert" data-testid="mcp.optIn.error">
        {{ error }}
      </p>
      <CommonAlertDialogFooter>
        <CommonAlertDialogCancel data-testid="mcp.optIn.cancel" @click="emit('cancel')">{{
          t('mcp.optIn.cancel')
        }}</CommonAlertDialogCancel>
        <CommonButton
          :variant="request.typed ? 'destructive' : 'default'"
          :disabled="!canConfirm"
          data-testid="mcp.optIn.confirm"
          @click="confirm()"
          >{{ t('mcp.optIn.confirm') }}</CommonButton
        >
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
