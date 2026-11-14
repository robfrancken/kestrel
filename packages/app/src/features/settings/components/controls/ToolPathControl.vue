<script setup lang="ts">
import { toSuiteError, type SettingKey } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { detection, toolOfSetting } from '#app/features/settings/composables/cloud-tools';
import { useSettingText } from '#app/features/settings/composables/search';
import { useShell } from '#app/shell/use-shell';
import TextControl from './TextControl.vue';

// A cloud tool's path (Settings → Cloud tools): the field, Choose… for main's file dialog, and Detect, which asks the
// core which file it would run (connections.cloud.tools) and says so under the field. Empty finds the tool for you. A
// path you set runs only once main's "Run a program?" box allowed it, so Detect can ask for it. A changed path drops
// the last answer, which was about the path before.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: string;
  invalid?: boolean;
  /** The schema's descriptor, which SettingRow hands every picker; a path is a plain string. */
  descriptor?: unknown;
  settingKey: SettingKey;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const { t } = useI18n();
const shell = useShell();
const text = useSettingText();
const tool = toolOfSetting(props.settingKey);

const detecting = shallowRef(false);
const answer = shallowRef<string | null>(null);
watch(
  () => props.modelValue,
  () => (answer.value = null),
);

async function choose(): Promise<void> {
  const title = t('settings.toolPath.chooseTitle', { name: text.label(props.settingKey) });
  const picked = (await shell.platform.openFile({ title }))?.[0];
  if (picked) emit('update', picked);
}

async function detect(): Promise<void> {
  if (tool === null || detecting.value) return;
  detecting.value = true;
  answer.value = null;
  try {
    const status = (await shell.core.connections.cloud.tools()).tools.find((found) => found.tool === tool);
    if (status) {
      const { key, params } = detection(status);
      answer.value = t(key, params);
    }
  } catch (cause) {
    answer.value = t('settings.toolPath.failed', { message: toSuiteError(cause).message });
  } finally {
    detecting.value = false;
  }
}
</script>

<template>
  <div class="grid gap-1.5">
    <div class="flex items-center gap-2">
      <TextControl
        :id="id"
        :testid="testid"
        :model-value="modelValue"
        :invalid="invalid"
        :placeholder="t('settings.toolPath.placeholder')"
        class="min-w-0 flex-1 font-mono"
        translate="no"
        @update="emit('update', $event)"
      />
      <CommonButton variant="outline" size="sm" :data-testid="`${testid}.choose`" @click="choose">{{
        t('settings.toolPath.choose')
      }}</CommonButton>
      <CommonButton variant="outline" size="sm" :data-testid="`${testid}.detect`" @click="detect">{{
        detecting ? t('settings.toolPath.detecting') : t('settings.toolPath.detect')
      }}</CommonButton>
    </div>
    <p
      v-if="answer"
      role="status"
      class="text-text-2 m-0 text-xs break-all"
      :data-testid="`${testid}.detected`"
    >
      {{ answer }}
    </p>
  </div>
</template>
