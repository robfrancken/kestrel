<script setup lang="ts">
import { Ellipsis, SquareCode } from '@lucide/vue';
import { CommonIconTile, CommonRadioCard, CommonRadioCardGroup } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { EDITOR_PRESETS, editorChoice } from '#app/features/settings/composables/editors';
import TextControl from './TextControl.vue';

// "Your code editor" (board SetGeneral v2): shell.editorCommand as four cards, VS Code, PhpStorm, Sublime Text and
// Other…; a card sets its editor's command, and Other… shows the command itself to type. A command that is no preset's
// shows as Other…; an empty one picks no card.
const props = defineProps<{
  id: string;
  testid: string;
  modelValue: string;
  invalid?: boolean;
  /** The schema's descriptor and the key, which SettingRow hands every picker; this one has no use for them. */
  descriptor?: unknown;
  settingKey?: string;
}>();
const emit = defineEmits<{ update: [value: string] }>();
const { t } = useI18n();

const OTHER = 'other';

/** Other… stays picked once chosen, even before a command is typed. */
const chosen = shallowRef(editorChoice(props.modelValue));
watch(
  () => props.modelValue,
  (command) => {
    if (chosen.value !== OTHER || editorChoice(command) !== '') chosen.value = editorChoice(command);
  },
);
const other = computed(() => chosen.value === OTHER);

function pick(value: string | undefined): void {
  if (value === undefined) return;
  chosen.value = value;
  const preset = EDITOR_PRESETS.find((p) => p.id === value);
  if (preset) emit('update', preset.command);
}
</script>

<template>
  <div class="grid gap-2">
    <CommonRadioCardGroup
      :model-value="chosen"
      :aria-label="t('settings.setting.shell.editorCommand.label')"
      class="grid-cols-2 sm:grid-cols-4"
      :data-testid="`${testid}.editors`"
      @update:model-value="pick($event as string | undefined)"
    >
      <CommonRadioCard
        v-for="preset in EDITOR_PRESETS"
        :key="preset.id"
        variant="outline"
        :value="preset.id"
        :data-testid="`${testid}.editor.${preset.id}`"
      >
        <template #title>
          <CommonIconTile :size="30"><SquareCode aria-hidden="true" /></CommonIconTile>
          <span translate="no">{{ preset.name }}</span>
        </template>
      </CommonRadioCard>
      <CommonRadioCard variant="outline" :value="OTHER" :data-testid="`${testid}.editor.other`">
        <template #title>
          <CommonIconTile :size="30"><Ellipsis aria-hidden="true" /></CommonIconTile>
          <span>{{ t('settings.editorCommand.other') }}</span>
        </template>
      </CommonRadioCard>
    </CommonRadioCardGroup>
    <TextControl
      v-if="other"
      :id="id"
      :testid="testid"
      :model-value="modelValue"
      :invalid="invalid"
      @update="emit('update', $event)"
    />
  </div>
</template>
