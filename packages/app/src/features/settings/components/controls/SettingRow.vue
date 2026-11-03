<script setup lang="ts">
import { RotateCcw } from '@lucide/vue';
import type { SettingKey } from '@suite/contracts';
import {
  CommonButton,
  CommonLabel,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { computed, useId } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingText } from '#app/features/settings/composables/search';
import { useSetting } from '#app/features/settings/composables/setting';
import SettingControl from './SettingControl.vue';

// One setting: label, description, its schema-driven control, "Reset to default" and an inline error
// (WP 2.7 item 2, acceptance criterion 2).
const props = defineProps<{ settingKey: SettingKey }>();
const text = useSettingText();
const { t } = useI18n();
const setting = useSetting(props.settingKey);
const id = `settings-${useId()}`;
const base = `settings.setting.${props.settingKey}`;
const label = computed(() => text.label(props.settingKey));
const description = computed(() => text.description(props.settingKey));
// A record, object or list of checkboxes has no single control a label can point at.
const single = !['record', 'object', 'enumList'].includes(setting.descriptor.kind);
// UI clarity, pass 2: Reset's tooltip says what it resets, or that there is nothing to reset.
const resetTip = computed(() =>
  setting.isDefault.value
    ? t('settings.resetNone', { name: label.value })
    : t('settings.resetLabel', { name: label.value }),
);
</script>

<template>
  <div
    class="grid grid-cols-[1fr_auto] items-start gap-x-6 gap-y-1 border-b border-line-faint pb-4 last:border-b-0"
    :data-testid="base"
    :data-setting-key="settingKey"
  >
    <div class="flex min-w-0 flex-col gap-1">
      <CommonLabel v-if="single" :for="id" class="text-text text-sm" :data-testid="`${base}.label`">{{
        label
      }}</CommonLabel>
      <span v-else :id="`${id}-label`" class="text-text text-sm font-medium" :data-testid="`${base}.label`">{{
        label
      }}</span>
      <p v-if="description" :id="`${id}-description`" class="text-text-2 text-xs">
        {{ description }}
      </p>
    </div>
    <CommonTooltipProvider :delay-duration="400">
      <CommonTooltip>
        <CommonTooltipTrigger as-child>
          <CommonButton
            variant="ghost"
            class="disabled:pointer-events-auto"
            :disabled="setting.isDefault.value"
            :aria-label="t('settings.resetLabel', { name: label })"
            :data-testid="`${base}.reset`"
            @click="setting.reset()"
          >
            <RotateCcw />{{ t('settings.reset') }}
          </CommonButton>
        </CommonTooltipTrigger>
        <CommonTooltipContent :data-testid="`${base}.reset.tooltip`">{{ resetTip }}</CommonTooltipContent>
      </CommonTooltip>
    </CommonTooltipProvider>
    <div class="col-span-2" :aria-describedby="description ? `${id}-description` : undefined">
      <SettingControl
        :id="id"
        :testid="`${base}.control`"
        :descriptor="setting.descriptor"
        :model-value="setting.value.value"
        :invalid="setting.error.value !== null"
        @update="setting.apply($event)"
      />
    </div>
    <p
      v-if="setting.error.value"
      role="alert"
      class="text-danger col-span-2 text-xs"
      :data-testid="`${base}.error`"
    >
      {{ setting.error.value }}
    </p>
  </div>
</template>
