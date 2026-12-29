<script setup lang="ts">
import { PRINCIPAL_NAME_MAX } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import AccountFields from './AccountFields.vue';

// A new user or role (WP 5.11 plan §2.9): a name, a host where accounts have hosts (`%` by default), and for a user an
// optional password typed twice. Create stages it; the password goes to the secret box as for any new password.

const props = defineProps<{ open: boolean; kind: 'user' | 'role'; hosts: boolean }>();
const emit = defineEmits<{
  create: [account: { name: string; host?: string; password?: string }];
  close: [];
}>();
const { t } = useI18n();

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
        <AccountFields
          v-model:name="name"
          v-model:host="host"
          v-model:password="password"
          v-model:confirm="confirm"
          :hosts="hosts"
          :with-password="kind === 'user'"
          test-id-prefix="users.new"
        />
        <p class="text-text-2 text-xs" data-testid="users.new.staged">{{ t('users.staged') }}</p>
        <CommonDialogFooter>
          <p
            v-if="createBlocked"
            class="text-muted-foreground self-center text-xs sm:mr-auto"
            data-testid="users.new.disabledReason"
          >
            {{ createBlocked }}
          </p>
          <CommonButton
            type="button"
            variant="secondary"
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
