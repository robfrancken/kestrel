<script setup lang="ts">
import { PRINCIPAL_NAME_MAX } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

// A new user or role (WP 5.11 plan §2.9): a name, a host where accounts have hosts (`%` by default), and for a user an
// optional password typed twice. Create stages it; the password goes to the secret box as for any new password.

const props = defineProps<{ open: boolean; kind: 'user' | 'role'; hosts: boolean }>();
const emit = defineEmits<{
  create: [account: { name: string; host?: string; password?: string }];
  close: [];
}>();
const { t } = useI18n();
const prefix = useId();

const name = shallowRef('');
const host = shallowRef('%');
const password = shallowRef('');
const confirm = shallowRef('');
watch(
  () => props.open,
  () => {
    name.value = '';
    host.value = '%';
    password.value = '';
    confirm.value = '';
  },
);
const mismatch = computed(() => confirm.value !== password.value);
const ready = computed(
  () => name.value.trim() !== '' && name.value.length <= PRINCIPAL_NAME_MAX && !mismatch.value,
);
// UI clarity: why Add to changes is disabled, or null when it isn't (a mismatch already says so above).
const createBlocked = computed(() => {
  if (name.value.trim() === '') return t('users.blocked.name');
  if (name.value.length > PRINCIPAL_NAME_MAX)
    return t('users.blocked.nameTooLong', { max: PRINCIPAL_NAME_MAX });
  return null;
});

function create(): void {
  if (!ready.value) return;
  emit('create', {
    name: name.value.trim(),
    ...(props.hosts ? { host: host.value.trim() || '%' } : {}),
    ...(props.kind === 'user' && password.value !== '' ? { password: password.value } : {}),
  });
  password.value = '';
  confirm.value = '';
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="sm:max-w-md" data-testid="users.new.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{
          t(kind === 'user' ? 'users.new.userTitle' : 'users.new.roleTitle')
        }}</CommonDialogTitle>
      </CommonDialogHeader>
      <form class="grid gap-3" @submit.prevent="create">
        <div class="grid gap-1">
          <CommonLabel :for="`${prefix}-name`">{{ t('users.new.name') }}</CommonLabel>
          <CommonInput
            :id="`${prefix}-name`"
            v-model="name"
            spellcheck="false"
            data-testid="users.new.name"
          />
        </div>
        <div v-if="hosts" class="grid gap-1">
          <CommonLabel :for="`${prefix}-host`">{{ t('users.new.host') }}</CommonLabel>
          <CommonInput
            :id="`${prefix}-host`"
            v-model="host"
            spellcheck="false"
            data-testid="users.new.host"
          />
        </div>
        <template v-if="kind === 'user'">
          <div class="grid gap-1">
            <CommonLabel :for="`${prefix}-password`">{{ t('users.password.value') }}</CommonLabel>
            <CommonInput
              :id="`${prefix}-password`"
              v-model="password"
              type="password"
              autocomplete="new-password"
              data-testid="users.new.password"
            />
          </div>
          <div class="grid gap-1">
            <CommonLabel :for="`${prefix}-confirm`">{{ t('users.password.confirm') }}</CommonLabel>
            <CommonInput
              :id="`${prefix}-confirm`"
              v-model="confirm"
              type="password"
              autocomplete="new-password"
              :aria-invalid="mismatch"
              data-testid="users.new.confirm"
            />
            <p v-if="mismatch" class="text-danger text-xs" role="alert">{{ t('users.password.mismatch') }}</p>
          </div>
        </template>
        <p class="text-text-2 text-xs" data-testid="users.new.staged">{{ t('users.staged') }}</p>
        <p v-if="createBlocked" class="text-text-2 text-xs" data-testid="users.new.disabledReason">
          {{ createBlocked }}
        </p>
        <CommonDialogFooter>
          <CommonButton
            type="button"
            variant="outline"
            data-testid="users.new.cancel"
            @click="emit('close')"
            >{{ t('users.cancel') }}</CommonButton
          >
          <CommonButton
            type="submit"
            :disabled="!ready"
            :disabled-reason="createBlocked"
            data-testid="users.new.create"
            >{{ t('users.new.create') }}</CommonButton
          >
        </CommonDialogFooter>
      </form>
    </CommonDialogContent>
  </CommonDialog>
</template>
