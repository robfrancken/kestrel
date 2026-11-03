<script setup lang="ts">
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// A new password (WP 5.11 plan §2.6): typed twice, or generated (24 letters and digits from crypto.getRandomValues),
// with a reveal toggle and an explicit Copy. Save hands the value to the tab, which puts it in the secret box at once;
// the fields are emptied whenever the dialog closes, so the value lives in this component only while it is open.

const props = defineProps<{ open: boolean; account: string }>();
const emit = defineEmits<{ save: [value: string]; close: [] }>();
const { t } = useI18n();
const shell = useShell();
const prefix = useId();

const value = shallowRef('');
const confirm = shallowRef('');
const reveal = shallowRef(false);
watch(
  () => props.open,
  () => {
    value.value = '';
    confirm.value = '';
    reveal.value = false;
  },
);
const mismatch = computed(() => confirm.value !== '' && confirm.value !== value.value);
const ready = computed(() => value.value !== '' && value.value === confirm.value);
// UI clarity: why Copy and Set password are disabled, or null when they aren't (a mismatch already says so above).
const copyBlocked = computed(() => (value.value === '' ? t('users.blocked.noPassword') : null));
const saveBlocked = computed(() => {
  if (value.value === '') return t('users.blocked.noPassword');
  if (confirm.value === '') return t('users.blocked.confirmPassword');
  return null;
});

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
function generate(): void {
  const bytes = crypto.getRandomValues(new Uint32Array(24));
  const generated = Array.from(bytes, (n) => ALPHABET[n % ALPHABET.length]).join('');
  value.value = generated;
  confirm.value = generated;
  reveal.value = true;
}

async function copy(): Promise<void> {
  await shell.platform.clipboard.writeText(value.value);
}

function save(): void {
  if (!ready.value) return;
  emit('save', value.value);
  value.value = '';
  confirm.value = '';
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="sm:max-w-md" data-testid="users.password.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('users.password.title') }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2" dir="ltr" style="unicode-bidi: isolate">{{
          t('users.password.description', { account })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="save">
        <div class="grid gap-1">
          <CommonLabel :for="`${prefix}-value`">{{ t('users.password.value') }}</CommonLabel>
          <CommonInput
            :id="`${prefix}-value`"
            v-model="value"
            :type="reveal ? 'text' : 'password'"
            autocomplete="new-password"
            spellcheck="false"
            data-testid="users.password.value"
          />
        </div>
        <div class="grid gap-1">
          <CommonLabel :for="`${prefix}-confirm`">{{ t('users.password.confirm') }}</CommonLabel>
          <CommonInput
            :id="`${prefix}-confirm`"
            v-model="confirm"
            :type="reveal ? 'text' : 'password'"
            autocomplete="new-password"
            spellcheck="false"
            :aria-invalid="mismatch"
            data-testid="users.password.confirm"
          />
          <p v-if="mismatch" class="text-danger text-xs" role="alert">{{ t('users.password.mismatch') }}</p>
        </div>
        <div class="flex flex-wrap items-center gap-3">
          <div class="flex items-center gap-1.5">
            <CommonCheckbox
              :id="`${prefix}-reveal`"
              :model-value="reveal"
              data-testid="users.password.reveal"
              @update:model-value="(checked) => (reveal = checked === true)"
            />
            <CommonLabel :for="`${prefix}-reveal`" class="text-xs">{{
              t('users.password.reveal')
            }}</CommonLabel>
          </div>
          <CommonButton
            type="button"
            size="sm"
            variant="outline"
            data-testid="users.password.generate"
            @click="generate"
            >{{ t('users.password.generate') }}</CommonButton
          >
          <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
          <span
            class="inline-flex"
            :title="copyBlocked ?? undefined"
            :tabindex="copyBlocked ? 0 : undefined"
            data-testid="users.password.copy.reason"
          >
            <CommonButton
              type="button"
              size="sm"
              variant="ghost"
              :disabled="copyBlocked !== null"
              data-testid="users.password.copy"
              @click="copy"
              >{{ t('users.password.copy') }}</CommonButton
            >
          </span>
        </div>
        <p v-if="saveBlocked" class="text-text-2 text-xs" data-testid="users.password.disabledReason">
          {{ saveBlocked }}
        </p>
        <CommonDialogFooter>
          <CommonButton
            type="button"
            variant="outline"
            data-testid="users.password.cancel"
            @click="emit('close')"
            >{{ t('users.cancel') }}</CommonButton
          >
          <CommonButton type="submit" :disabled="!ready" data-testid="users.password.save">{{
            t('users.password.save')
          }}</CommonButton>
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
