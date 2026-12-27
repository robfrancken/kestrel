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

import type { ConfirmQueue, LowerLevelRequest, Pending } from '../composables/confirm-queue';
import { useSafetyContext } from '../composables/context';
import { levelKey } from '../composables/levels';

// Asks before safe mode goes down on a production connection; turning it off needs the typed name (WP 2.6 item 2).
const props = defineProps<{ queue: ConfirmQueue<LowerLevelRequest> }>();
const ctx = useSafetyContext();
const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);

const current = computed<Pending<LowerLevelRequest> | null>(() => props.queue.items.value[0] ?? null);
const request = computed(() => current.value?.request ?? null);
const typed = shallowRef('');
watch(current, (item, previous) => {
  if (item?.id === previous?.id) return;
  typed.value = '';
  ctx.context.set('focus', item ? 'dialog' : 'other');
});

const canConfirm = computed(
  () =>
    request.value !== null && (!request.value.requireTypedName || typed.value === request.value.typedText),
);
// UI clarity: why the confirm button is disabled, or null when it isn't.
const confirmBlocked = computed(() => {
  const r = request.value;
  if (r === null || !r.requireTypedName || typed.value === r.typedText) return null;
  return typed.value === ''
    ? t('safety.confirm.blocked.typeName', { name: r.typedText })
    : t('safety.confirm.blocked.mismatch', { name: r.typedText });
});

function answer(ok: boolean): void {
  const item = current.value;
  if (item) props.queue.answer(item.id, ok && canConfirm.value);
}
function confirm(): void {
  if (canConfirm.value) answer(true);
}
function dismissed(): void {
  const id = current.value?.id;
  queueMicrotask(() => {
    if (id !== undefined && current.value?.id === id) answer(false);
  });
}
function focusCancel(event: Event): void {
  event.preventDefault();
  document.querySelector<HTMLElement>('[data-testid="safety.lower.cancel"]')?.focus();
}
</script>

<template>
  <CommonAlertDialog :open="current !== null" @update:open="(open: boolean) => !open && dismissed()">
    <CommonAlertDialogContent
      v-if="current && request"
      :key="current.id"
      data-testid="safety.lower.dialog"
      @open-auto-focus="focusCancel"
    >
      <CommonAlertDialogHeader>
        <CommonAlertDialogTitle data-testid="safety.lower.heading">{{
          t(request.scope === 'connection' ? 'safety.lower.heading' : 'safety.lower.defaultHeading', {
            connection: request.connectionName,
            environment: t(`safety.environmentName.${request.environment}`),
          })
        }}</CommonAlertDialogTitle>
        <CommonAlertDialogDescription class="text-text-2" data-testid="safety.lower.message">{{
          t('safety.lower.message', { from: t(levelKey(request.from)), to: t(levelKey(request.to)) })
        }}</CommonAlertDialogDescription>
      </CommonAlertDialogHeader>
      <div v-if="request.requireTypedName" class="grid gap-1.5">
        <p class="text-sm" data-testid="safety.lower.typedExplanation">
          {{
            t(
              request.scope === 'connection'
                ? 'safety.lower.typedExplanation'
                : 'safety.lower.defaultTypedExplanation',
              { name: request.typedText },
            )
          }}
        </p>
        <CommonLabel for="safety-lower-typed">{{ t('safety.confirm.typedLabel') }}</CommonLabel>
        <CommonInput
          id="safety-lower-typed"
          v-model="typed"
          size="form"
          autocomplete="off"
          spellcheck="false"
          :placeholder="request.typedText"
          data-testid="safety.lower.typedName"
          @keydown.enter.prevent="confirm()"
        />
      </div>
      <CommonAlertDialogFooter>
        <!-- Only once something is typed: before, the line above the field already says what to type. -->
        <p
          v-if="confirmBlocked && typed !== ''"
          class="text-text-2 self-center text-xs sm:mr-auto"
          data-testid="safety.lower.disabledReason"
        >
          {{ confirmBlocked }}
        </p>
        <CommonAlertDialogCancel data-testid="safety.lower.cancel" @click="answer(false)">{{
          t('safety.confirm.cancel')
        }}</CommonAlertDialogCancel>
        <CommonButton
          variant="destructive"
          :disabled="!canConfirm"
          :disabled-reason="confirmBlocked"
          data-testid="safety.lower.confirm"
          @click="confirm()"
          >{{ t('safety.lower.confirm', { level: t(levelKey(request.to)) }) }}</CommonButton
        >
      </CommonAlertDialogFooter>
    </CommonAlertDialogContent>
  </CommonAlertDialog>
</template>
