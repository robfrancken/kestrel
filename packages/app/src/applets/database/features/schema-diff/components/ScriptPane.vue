<script setup lang="ts">
import type { SqlDialect } from '@suite/sql-tools';
import {
  CommonAlert,
  CommonAlertDescription,
  CommonAlertTitle,
  CommonButton,
  CommonSpinner,
  CommonToggleGroup,
  CommonToggleGroupItem,
} from '@suite/ui-kit';
import { ClipboardCopy, FileDown, Play, SquareTerminal } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import type { ScriptResult } from '../composables/session';
import type { ScriptFormat } from '../types';
import ScriptText from './ScriptText.vue';

// The script for the checked differences (WP 5.12 §2.7): SQL or a Laravel migration, its warnings, and Copy, Save as
// file, Open in query tab (SQL only, while that command exists) and Apply, the toolbar's one primary action.
const props = defineProps<{
  script: ScriptResult | null;
  format: ScriptFormat;
  scripting: boolean;
  dialect: SqlDialect;
  canOpenInQuery: boolean;
  /** The target scope, named on Apply: the database the changes run on. */
  targetLabel: string;
}>();
const emit = defineEmits<{
  format: [ScriptFormat];
  copy: [];
  save: [];
  openInQuery: [];
  apply: [];
}>();
const { t } = useI18n();

const FORMATS: ScriptFormat[] = ['sql', 'laravel'];
const empty = computed(() => (props.script?.statements.length ?? 0) === 0);
// UI clarity: why the script's actions are disabled, or null when they aren't; Open in query tab also needs SQL.
// A script with no statements means the checked differences need none; no script means nothing is checked.
const scriptBlocked = computed(() => {
  if (!empty.value) return null;
  if (props.scripting) return t('schemaDiff.script.writing');
  return props.script ? t('schemaDiff.script.noStatements') : t('schemaDiff.script.nothingChecked');
});
const openBlocked = computed(
  () => scriptBlocked.value ?? (props.format === 'sql' ? null : t('schemaDiff.script.sqlOnly')),
);
const pickFormat = (value: unknown) => {
  if (FORMATS.includes(value as ScriptFormat)) emit('format', value as ScriptFormat);
};
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('schemaDiff.script.label')"
    data-testid="schemaDiff.script"
  >
    <div
      role="toolbar"
      :aria-label="t('schemaDiff.script.label')"
      class="flex flex-wrap items-center gap-1 border-b px-2 py-1"
    >
      <CommonToggleGroup
        type="single"
        variant="outline"
        size="sm"
        :spacing="0"
        :model-value="format"
        :aria-label="t('schemaDiff.script.format')"
        data-testid="schemaDiff.script.format"
        @update:model-value="pickFormat"
      >
        <CommonToggleGroupItem
          v-for="value in FORMATS"
          :key="value"
          :value="value"
          :data-testid="`schemaDiff.script.format.${value}`"
        >
          {{ t(`schemaDiff.script.${value}`) }}
        </CommonToggleGroupItem>
      </CommonToggleGroup>
      <CommonSpinner v-if="scripting" class="size-3.5" :aria-label="t('schemaDiff.script.scripting')" />
      <div class="ml-auto flex items-center gap-1">
        <!-- A disabled button gets no pointer events: the wrapper carries the reason's tooltip. -->
        <span
          class="inline-flex"
          :title="scriptBlocked ?? undefined"
          :tabindex="scriptBlocked ? 0 : undefined"
          data-testid="schemaDiff.script.copy.reason"
        >
          <CommonButton
            variant="outline"
            size="sm"
            :disabled="scriptBlocked !== null"
            data-testid="schemaDiff.script.copy"
            @click="emit('copy')"
          >
            <ClipboardCopy class="size-3.5" />{{ t('schemaDiff.script.copy') }}
          </CommonButton>
        </span>
        <span
          class="inline-flex"
          :title="scriptBlocked ?? undefined"
          :tabindex="scriptBlocked ? 0 : undefined"
          data-testid="schemaDiff.script.save.reason"
        >
          <CommonButton
            variant="outline"
            size="sm"
            :disabled="scriptBlocked !== null"
            data-testid="schemaDiff.script.save"
            @click="emit('save')"
          >
            <FileDown class="size-3.5" />{{ t('schemaDiff.script.save') }}
          </CommonButton>
        </span>
        <span
          v-if="canOpenInQuery"
          class="inline-flex"
          :title="openBlocked ?? undefined"
          :tabindex="openBlocked ? 0 : undefined"
          data-testid="schemaDiff.script.openInQuery.reason"
        >
          <CommonButton
            variant="outline"
            size="sm"
            :disabled="openBlocked !== null"
            data-testid="schemaDiff.script.openInQuery"
            @click="emit('openInQuery')"
          >
            <SquareTerminal class="size-3.5" />{{ t('schemaDiff.script.openInQuery') }}
          </CommonButton>
        </span>
        <span
          class="inline-flex"
          :title="scriptBlocked ?? undefined"
          :tabindex="scriptBlocked ? 0 : undefined"
          data-testid="schemaDiff.script.apply.reason"
        >
          <CommonButton
            size="sm"
            :disabled="scriptBlocked !== null"
            :title="t('schemaDiff.script.applyHelp')"
            data-testid="schemaDiff.script.apply"
            @click="emit('apply')"
          >
            <Play class="size-3.5" />{{ t('schemaDiff.script.apply', { target: targetLabel }) }}
          </CommonButton>
        </span>
        <ShortcutHint command-id="schemaDiff.apply" />
      </div>
    </div>
    <CommonAlert
      v-if="script && script.warnings.length > 0"
      class="m-2"
      data-testid="schemaDiff.script.warnings"
    >
      <CommonAlertTitle>{{ t('schemaDiff.script.warnings') }}</CommonAlertTitle>
      <CommonAlertDescription>
        <ul class="list-disc pl-4">
          <li v-for="warning in script.warnings" :key="warning">{{ warning }}</li>
        </ul>
      </CommonAlertDescription>
    </CommonAlert>
    <p v-if="empty" class="text-text-2 p-3 text-sm">
      {{ script ? t('schemaDiff.script.noStatements') : t('schemaDiff.script.empty') }}
    </p>
    <ScriptText
      v-else-if="script"
      class="flex-1"
      :sql="script.text"
      :dialect="format === 'sql' ? dialect : 'generic'"
      :label="t('schemaDiff.script.label')"
      test-id="schemaDiff.script.text"
    />
  </section>
</template>
