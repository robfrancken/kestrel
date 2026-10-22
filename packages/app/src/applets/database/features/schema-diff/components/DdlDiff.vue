<script setup lang="ts">
import type { DiffItem } from '@suite/contracts';
import { SqlDiffView, type EditorSettings } from '@suite/sql-editor';
import type { SqlDialect } from '@suite/sql-tools';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '#app/shell/stores/settings';

// The focused difference's definition on each side (WP 5.12 §2.7, PR 6's SqlDiffView): source left, target right,
// both read-only, unchanged runs folded. A side without the object is empty.
const props = defineProps<{
  item: DiffItem | null;
  sourceLabel: string;
  targetLabel: string;
  dialect: SqlDialect;
}>();
const { t } = useI18n();
const settings = useSettingsStore();

const editorSettings = computed<EditorSettings>(() => ({
  fontFamily: settings.get('editor.fontFamily'),
  fontSize: settings.get('editor.fontSize'),
  tabSize: settings.get('editor.tabSize'),
  lineNumbers: settings.get('editor.lineNumbers'),
  // Always wrapped: each side is half the width, and a side that scrolled sideways would be a scroller the keyboard
  // can't reach (the sides are read-only, so they never take the focus).
  wordWrap: true,
  autocomplete: false,
}));
const phrases = computed(() => ({ '$ unchanged lines': t('schemaDiff.ddl.unchanged') }));
</script>

<template>
  <section
    tabindex="-1"
    class="flex h-full min-h-0 flex-col outline-none"
    :aria-label="t('schemaDiff.ddl.label')"
    data-testid="schemaDiff.ddl"
  >
    <SqlDiffView
      v-if="props.item"
      :key="props.item.id"
      class="min-h-0 flex-1"
      :left="props.item.sourceDdl ?? ''"
      :right="props.item.targetDdl ?? ''"
      :dialect="dialect"
      :settings="editorSettings"
      :left-label="t('schemaDiff.ddl.source', { scope: sourceLabel })"
      :right-label="t('schemaDiff.ddl.target', { scope: targetLabel })"
      :phrases="phrases"
    />
    <p v-else class="text-text-2 p-3 text-sm">{{ t('schemaDiff.ddl.pick') }}</p>
  </section>
</template>
