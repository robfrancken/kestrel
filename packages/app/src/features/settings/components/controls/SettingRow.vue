<script setup lang="ts">
import { RotateCcw } from '@lucide/vue';
import type { SettingKey } from '@suite/contracts';
import {
  CommonButton,
  CommonSettingRow,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { computed, useId, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingText } from '#app/features/settings/composables/search';
import { useSetting } from '#app/features/settings/composables/setting';
import CardChoiceControl from './CardChoiceControl.vue';
import EditorCommandControl from './EditorCommandControl.vue';
import PhpBinaryControl from './PhpBinaryControl.vue';
import SegmentedControl from './SegmentedControl.vue';
import SettingControl from './SettingControl.vue';
import ToolPathControl from './ToolPathControl.vue';

// One setting (WP 2.7 item 2, acceptance criterion 2; UI design pass §2): its label and one sentence of help on the
// left, its schema-driven control and a quiet "Reset to default" on the right, and an inline error under the row. A
// list, a key/value editor or an object's fields sit under the label instead. What doesn't fit the one sentence (edge
// cases, platform notes, examples) opens under the help from a "Details" toggle at the end of the label's line. No icon
// tile leads it (UI design pass, "Icon tiles: only where they carry meaning").
const props = defineProps<{ settingKey: SettingKey }>();
const text = useSettingText();
const { t } = useI18n();
const setting = useSetting(props.settingKey);
const id = `settings-${useId()}`;
const base = `settings.setting.${props.settingKey}`;
const label = computed(() => text.label(props.settingKey));
const description = computed(() => text.description(props.settingKey));
const details = computed(() => text.details(props.settingKey));
/**
 * Settings v2's visual pickers, in place of the schema's control (board SetGeneral: "Your code editor"), a cloud
 * tool's path with Choose… and Detect, and {applet.code}'s PHP with the PHPs found (B9).
 */
const PICKERS: Partial<Record<SettingKey, Component>> = {
  'shell.editorCommand': EditorCommandControl,
  'review.mode': CardChoiceControl,
  'connections.awsCliPath': ToolPathControl,
  'connections.ssmPluginPath': ToolPathControl,
  'connections.kubectlPath': ToolPathControl,
  'connections.azCliPath': ToolPathControl,
  'connections.cloudSqlProxyPath': ToolPathControl,
  'code.phpBinary': PhpBinaryControl,
};
/** Settings v2's controls for a choice of two or three, beside the label (boards SetAppearance and on). */
const INLINE: Partial<Record<SettingKey, Component>> = {
  'appearance.theme': SegmentedControl,
  'appearance.density': SegmentedControl,
  'editor.keyBindings': SegmentedControl,
  'editor.formatKeywordCase': SegmentedControl,
  'sites.containerRuntime': SegmentedControl,
};
const picker = PICKERS[props.settingKey];
const inline = INLINE[props.settingKey];
// A record, object or list of checkboxes has no single control a label can point at; a picker sits under its label.
const single = !picker && !['record', 'object', 'enumList'].includes(setting.descriptor.kind);
// UI clarity, pass 2: Reset's tooltip says what it resets, or that there is nothing to reset.
const resetTip = computed(() =>
  setting.isDefault.value
    ? t('settings.resetNone', { name: label.value })
    : t('settings.resetLabel', { name: label.value }),
);
</script>

<template>
  <CommonSettingRow
    :id="id"
    :label="label"
    :help="description || undefined"
    :details-label="t('settings.details')"
    :stacked="!single"
    :data-testid="base"
    :data-setting-key="settingKey"
  >
    <template #default="{ labelId, describedBy }">
      <div class="flex items-start gap-1">
        <component
          :is="inline ?? SettingControl"
          v-if="single"
          :id="id"
          :testid="`${base}.control`"
          :descriptor="setting.descriptor"
          :model-value="setting.value.value"
          :invalid="setting.error.value !== null"
          :aria-labelledby="inline ? labelId : undefined"
          :aria-describedby="describedBy"
          :unit="inline ? undefined : text.unit(settingKey) || undefined"
          @update="setting.apply($event)"
        />
        <div
          v-else
          role="group"
          class="min-w-0 flex-1"
          :aria-labelledby="labelId"
          :aria-describedby="describedBy"
        >
          <component
            :is="picker ?? SettingControl"
            v-bind="picker ? { settingKey } : {}"
            :id="id"
            :testid="`${base}.control`"
            :descriptor="setting.descriptor"
            :model-value="setting.value.value"
            :invalid="setting.error.value !== null"
            @update="setting.apply($event)"
          />
        </div>
        <CommonTooltipProvider :delay-duration="400">
          <CommonTooltip>
            <CommonTooltipTrigger as-child>
              <CommonButton
                variant="ghost"
                size="icon-sm"
                class="text-text-3 disabled:pointer-events-auto"
                :disabled="setting.isDefault.value"
                :aria-label="t('settings.resetLabel', { name: label })"
                :data-testid="`${base}.reset`"
                @click="setting.reset()"
              >
                <RotateCcw />
              </CommonButton>
            </CommonTooltipTrigger>
            <CommonTooltipContent :data-testid="`${base}.reset.tooltip`">{{ resetTip }}</CommonTooltipContent>
          </CommonTooltip>
        </CommonTooltipProvider>
      </div>
    </template>
    <template v-if="details" #details>
      <p class="text-text-2 text-xs whitespace-pre-line">{{ details }}</p>
    </template>
    <template v-if="setting.error.value" #message>
      <p role="alert" class="text-danger text-xs" :data-testid="`${base}.error`">
        {{ setting.error.value }}
      </p>
    </template>
  </CommonSettingRow>
</template>
