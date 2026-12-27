<script setup lang="ts">
import type { DbPrincipal } from '@suite/contracts';
import {
  CommonButton,
  CommonCheckbox,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonNativeSelect,
  CommonNativeSelectOption,
} from '@suite/ui-kit';
import { computed, shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { accountLabel } from '../composables/format';

// Dropping an account (WP 5.11 plan §2.9). Where the driver can (Postgres, `dropOwned`), it offers to reassign what
// the role owns to another role, and to drop what it owns (off by default; its label says it drops the objects).
// Staging the drop takes the account's other staged changes with it.

const props = defineProps<{
  open: boolean;
  principal: DbPrincipal | null;
  roles: DbPrincipal[];
  dropOwned: boolean;
}>();
const emit = defineEmits<{ drop: [options: { reassignTo?: string; dropOwned?: boolean }]; close: [] }>();
const { t } = useI18n();
const prefix = useId();

const reassignTo = shallowRef('');
const dropOwnedToo = shallowRef(false);
watch(
  () => props.open,
  () => {
    reassignTo.value = '';
    dropOwnedToo.value = false;
  },
);
const others = computed(() => props.roles.filter((role) => role.name !== props.principal?.name));

function drop(): void {
  emit('drop', {
    ...(reassignTo.value === '' ? {} : { reassignTo: reassignTo.value }),
    ...(dropOwnedToo.value ? { dropOwned: true } : {}),
  });
}
</script>

<template>
  <CommonDialog :open="open" @update:open="(open: boolean) => !open && emit('close')">
    <CommonDialogContent class="sm:max-w-md" data-testid="users.drop.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle dir="ltr" style="unicode-bidi: isolate">{{
          t('users.drop.title', { account: principal ? accountLabel(principal) : '' })
        }}</CommonDialogTitle>
        <CommonDialogDescription class="text-text-2">{{
          t('users.drop.description')
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div v-if="dropOwned" class="grid gap-3">
        <div class="grid gap-1">
          <CommonLabel :for="`${prefix}-reassign`">{{ t('users.drop.reassignTo') }}</CommonLabel>
          <CommonNativeSelect
            :id="`${prefix}-reassign`"
            v-model="reassignTo"
            size="form"
            data-testid="users.drop.reassignTo"
          >
            <CommonNativeSelectOption value="">{{ t('users.drop.noReassign') }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="role in others" :key="role.name" :value="role.name">{{
              accountLabel(role)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </div>
        <div class="flex items-center gap-2">
          <CommonCheckbox
            :id="`${prefix}-owned`"
            :model-value="dropOwnedToo"
            data-testid="users.drop.dropOwned"
            @update:model-value="(checked) => (dropOwnedToo = checked === true)"
          />
          <CommonLabel :for="`${prefix}-owned`">{{ t('users.drop.dropOwned') }}</CommonLabel>
        </div>
      </div>
      <p class="text-text-2 text-xs" data-testid="users.drop.staged">
        {{ t('users.staged') }}
        <template v-if="dropOwned && reassignTo === '' && !dropOwnedToo">{{
          t('users.drop.ownedHint')
        }}</template>
      </p>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="users.drop.cancel" @click="emit('close')">{{
          t('users.cancel')
        }}</CommonButton>
        <CommonButton variant="destructive" data-testid="users.drop.confirm" @click="drop">{{
          t('users.drop.confirm')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
