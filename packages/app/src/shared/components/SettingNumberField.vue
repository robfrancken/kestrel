<script setup lang="ts">
import type { SettingKey } from '@suite/contracts';
import { CommonInput, CommonSettingRow } from '@suite/ui-kit';
import { shallowRef, useId, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';

// A whole-number setting inside a custom settings section (Settings → Agents' and Settings → AI's limits), as a
// settings row (UI design pass §2): applies on change (Enter or leaving the field); a value the core rejects stays in the field with
// `invalidText` beside it. `testid` names the input; its error is `<testid>.error`. Its field is laid out as Settings'
// own number rows are (one width, room for a unit, then the Reset button's room), so it ends on their edge (the polish
// pass, 2026-12-24).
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
  <CommonSettingRow
    :id="id"
    :label="t(`settings.setting.${settingKey}.label`)"
    :help="t(`settings.setting.${settingKey}.description`)"
    :data-setting-key="settingKey"
  >
    <template #default="{ describedBy }">
      <span class="flex items-start gap-1">
        <span class="inline-flex items-center gap-2">
          <CommonInput
            :id="id"
            :model-value="text"
            type="number"
            inputmode="numeric"
            :min="min"
            :max="max"
            class="w-24"
            :aria-describedby="describedBy"
            :aria-invalid="invalid ? 'true' : undefined"
            :data-testid="testid"
            @update:model-value="(value: string | number) => (text = String(value))"
            @change="apply"
          />
          <span class="min-w-14" aria-hidden="true" />
        </span>
        <span class="size-8 shrink-0" aria-hidden="true" />
      </span>
    </template>
    <template v-if="invalid" #message>
      <p class="text-destructive text-sm" role="alert" :data-testid="`${testid}.error`">
        {{ invalidText }}
      </p>
    </template>
  </CommonSettingRow>
</template>
