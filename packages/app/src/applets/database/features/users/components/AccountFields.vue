<script setup lang="ts">
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

// A new account's fields (WP 5.11 plan §2.9), shared by New user / New role and From template…: its name, its host
// where accounts have hosts, and, for a login account, a password typed twice. The dialog owns the values and clears
// the password once it is staged; `<testIdPrefix>.name`, `.host`, `.password` and `.confirm` name the inputs.

defineProps<{ hosts: boolean; withPassword: boolean; testIdPrefix: string }>();
const name = defineModel<string>('name', { required: true });
const host = defineModel<string>('host', { required: true });
const password = defineModel<string>('password', { required: true });
const confirm = defineModel<string>('confirm', { required: true });
const { t } = useI18n();
const prefix = useId();
const mismatch = computed(() => confirm.value !== password.value);
</script>

<template>
  <div class="grid gap-1">
    <CommonLabel :for="`${prefix}-name`">{{ t('users.new.name') }}</CommonLabel>
    <CommonInput
      :id="`${prefix}-name`"
      v-model="name"
      size="form"
      spellcheck="false"
      :data-testid="`${testIdPrefix}.name`"
    />
  </div>
  <div v-if="hosts" class="grid gap-1">
    <CommonLabel :for="`${prefix}-host`">{{ t('users.new.host') }}</CommonLabel>
    <CommonInput
      :id="`${prefix}-host`"
      v-model="host"
      size="form"
      spellcheck="false"
      :data-testid="`${testIdPrefix}.host`"
    />
  </div>
  <template v-if="withPassword">
    <div class="grid gap-1">
      <CommonLabel :for="`${prefix}-password`">{{ t('users.password.value') }}</CommonLabel>
      <CommonInput
        :id="`${prefix}-password`"
        v-model="password"
        size="form"
        type="password"
        autocomplete="new-password"
        :data-testid="`${testIdPrefix}.password`"
      />
    </div>
    <div class="grid gap-1">
      <CommonLabel :for="`${prefix}-confirm`">{{ t('users.password.confirm') }}</CommonLabel>
      <CommonInput
        :id="`${prefix}-confirm`"
        v-model="confirm"
        size="form"
        type="password"
        autocomplete="new-password"
        :aria-invalid="mismatch"
        :data-testid="`${testIdPrefix}.confirm`"
      />
      <p v-if="mismatch" class="text-danger text-xs" role="alert">{{ t('users.password.mismatch') }}</p>
    </div>
  </template>
</template>
