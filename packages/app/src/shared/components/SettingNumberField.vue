<script setup lang="ts">
import type { SettingKey } from '@suite/contracts';
import { CommonInput, CommonLabel } from '@suite/ui-kit';
import { shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';

// A whole-number setting inside a custom settings section (Settings → Agents' and Settings → AI's limits), as a
// settings row: applies on change (Enter or leaving the field); a value the core rejects stays in the field with
// `invalidText` beside it. `testid` names the input; its error is `<testid>.error`.
const props = defineProps<{
  settingKey: SettingKey;
  testid: string;
  min: number;
  max: number;
  invalidText: string;
}>();
const settings = useSettingsStore();
const { t } = useI18n();

const text = shallowRef('');
const invalid = shallowRef(false);
watch(
  () => settings.settings[props.settingKey],
  (value) => {
    text.value = typeof value === 'number' ? String(value) : '';
    invalid.value = false;
  },
  { immediate: true },
);

async function apply(event: Event): Promise<void> {
  text.value = (event.target as HTMLInputElement).value;
  try {
    await settings.set(props.settingKey, Number(text.value));
    invalid.value = false;
  } catch {
    invalid.value = true;
  }
}

const id = `setting-number-${useId()}`;
</script>

<template>
  <div class="flex flex-col gap-1" :data-setting-key="settingKey">
    <CommonLabel :for="id">{{ t(`settings.setting.${settingKey}.label`) }}</CommonLabel>
    <p :id="`${id}-description`" class="text-text-2 text-sm">
      {{ t(`settings.setting.${settingKey}.description`) }}
    </p>
    <CommonInput
      :id="id"
      :model-value="text"
      type="number"
      inputmode="numeric"
      :min="min"
      :max="max"
      class="w-36"
      :aria-describedby="`${id}-description`"
      :aria-invalid="invalid ? 'true' : undefined"
      :data-testid="testid"
      @update:model-value="(value: string | number) => (text = String(value))"
      @change="apply"
    />
    <p v-if="invalid" class="text-destructive text-sm" role="alert" :data-testid="`${testid}.error`">
      {{ invalidText }}
    </p>
  </div>
</template>
