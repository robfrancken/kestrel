<script setup lang="ts">
import { CONFIG_PARAMETER_PATTERN, type DbPrincipal } from '@suite/contracts';
import { CommonButton, CommonInput, CommonLabel } from '@suite/ui-kit';
import { computed, shallowRef, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { visibleControls } from '#app/shared/controls';
import { settingKey, type StagedChange } from '../composables/changes';
import { refOf } from '../composables/tab';

// A role's own settings (WP 5.11 plan §2.9, Postgres `ALTER ROLE … SET`): each one listed, editable and resettable,
// and Add for a new one. An edit stages setConfig; a staged value shows on its row.

const props = defineProps<{ principal: DbPrincipal; changes: StagedChange[]; canChange: boolean }>();
const emit = defineEmits<{ set: [parameter: string, value: string | null] }>();
const { t } = useI18n();
const prefix = useId();

const staged = (parameter: string) =>
  props.changes.find((change) => change.key === settingKey(refOf(props.principal), parameter))?.op;
const rows = computed(() => {
  const listed = props.principal.config ?? [];
  const added = props.changes.flatMap((change) =>
    change.op.kind === 'setConfig' &&
    change.op.name === props.principal.name &&
    change.op.value !== null &&
    !listed.some((entry) => change.op.kind === 'setConfig' && entry.parameter === change.op.parameter)
      ? [{ parameter: change.op.parameter, value: change.op.value }]
      : [],
  );
  return [...listed, ...added].map((entry) => {
    const op = staged(entry.parameter);
    const value = op?.kind === 'setConfig' ? op.value : entry.value;
    return {
      parameter: entry.parameter,
      value: value ?? entry.value,
      resetting: op?.kind === 'setConfig' && op.value === null,
    };
  });
});

const parameter = shallowRef('');
const value = shallowRef('');
const valid = computed(() => CONFIG_PARAMETER_PATTERN.test(parameter.value.trim()));
// UI clarity: why Add setting is disabled, or null when it isn't.
const addBlocked = computed(() => {
  if (parameter.value.trim() === '') return t('users.blocked.settingName');
  return valid.value ? null : t('users.blocked.settingPattern');
});

function add(): void {
  if (!valid.value) return;
  emit('set', parameter.value.trim(), value.value);
  parameter.value = '';
  value.value = '';
}
</script>

<template>
  <div class="grid gap-3" data-testid="users.settings">
    <p v-if="rows.length === 0" class="text-text-2 text-sm">{{ t('users.settings.none') }}</p>
    <ul class="grid gap-1.5">
      <li
        v-for="row in rows"
        :key="row.parameter"
        class="flex items-center gap-2"
        data-testid="users.settings.row"
      >
        <span class="w-48 truncate font-mono text-xs" data-testid="users.settings.parameter">{{
          visibleControls(row.parameter)
        }}</span>
        <CommonInput
          :model-value="row.value"
          dir="ltr"
          class="h-8 max-w-sm flex-1"
          :aria-label="t('users.settings.valueOf', { parameter: row.parameter })"
          :disabled="!canChange || row.resetting"
          data-testid="users.settings.value"
          @change="(event: Event) => emit('set', row.parameter, (event.target as HTMLInputElement).value)"
        />
        <StatusPill v-if="row.resetting" tone="warning" :label="t('users.settings.resetting')" />
        <CommonButton
          v-else-if="canChange"
          size="sm"
          variant="ghost"
          data-testid="users.settings.reset"
          @click="emit('set', row.parameter, null)"
          >{{ t('users.settings.reset') }}</CommonButton
        >
      </li>
    </ul>
    <div v-if="canChange" class="flex flex-wrap items-end gap-2">
      <div class="grid gap-1">
        <CommonLabel :for="`${prefix}-parameter`" class="text-xs">{{
          t('users.settings.parameter')
        }}</CommonLabel>
        <CommonInput
          :id="`${prefix}-parameter`"
          v-model="parameter"
          class="h-8 w-48 font-mono"
          data-testid="users.settings.newParameter"
        />
      </div>
      <div class="grid gap-1">
        <CommonLabel :for="`${prefix}-value`" class="text-xs">{{ t('users.settings.value') }}</CommonLabel>
        <CommonInput
          :id="`${prefix}-value`"
          v-model="value"
          class="h-8 w-48"
          data-testid="users.settings.newValue"
        />
      </div>
      <CommonButton size="sm" :disabled="addBlocked !== null" data-testid="users.settings.add" @click="add">{{
        t('users.settings.add')
      }}</CommonButton>
      <span
        v-if="addBlocked"
        class="text-text-2 self-center text-xs"
        data-testid="users.settings.add.reason"
        >{{ addBlocked }}</span
      >
    </div>
  </div>
</template>
