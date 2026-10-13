<script setup lang="ts">
import { SqlEditor, type EditorSettings, type SqlEditorApi } from '@suite/sql-editor';
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TabOf } from '../../../../../shell/types';
import { useShell } from '../../../../../shell/use-shell';
import { editorKeymapFor } from '../composables/editor-keys';
import { formatTab } from '../composables/format';
import type { QueryTabPayload } from '../composables/tab-controller';
import { queryTabs } from '../stores/query-tabs';
import PendingEditsDialog from '../editing/PendingEditsDialog.vue';
import ResultsArea from './ResultsArea.vue';
import Toolbar from './Toolbar.vue';

// The query tab (WP 2.3 items 1–2): a read-only banner, the toolbar, and the editor over the results in a split
// whose size persists in the tab payload.
const props = defineProps<{ tab: TabOf<QueryTabPayload> }>();
const { t } = useI18n();
const shell = useShell();
const controller = queryTabs()?.get(props.tab.id) ?? null;
const settings = controller?.deps.settings;

const payload = computed(() => controller?.payload());
const orientation = computed(() => payload.value?.orientation ?? 'vertical');
const readOnly = computed(() => shell.context.get('safety.level') === 'readOnly');

const editorSettings = computed<EditorSettings>(() => {
  const s = settings?.settings;
  return {
    fontFamily: s?.['editor.fontFamily'] ?? '',
    fontSize: s?.['editor.fontSize'] ?? 13,
    tabSize: s?.['editor.tabSize'] ?? 2,
    lineNumbers: s?.['editor.lineNumbers'] ?? true,
    wordWrap: s?.['editor.wordWrap'] ?? false,
    autocomplete: s?.['editor.autocomplete'] ?? true,
  };
});

/** The user's overrides of the editor's own keys (spec 02 §9.5: command id → key, '' unbinds). */
const editorKeymap = computed(() =>
  editorKeymapFor(settings?.settings['keymap.overrides'] ?? {}, shell.platform.platform),
);

const editor = useTemplateRef<SqlEditorApi>('editor');
watch(editor, (api) => controller?.attachEditor(api ?? null));
onBeforeUnmount(() => controller?.attachEditor(null));

function onLayout(sizes: number[]): void {
  const first = sizes[0];
  if (controller && first !== undefined && Math.round(first) !== payload.value?.split)
    controller.setSplit(Math.round(first));
}
</script>

<template>
  <div v-if="controller" class="flex h-full min-h-0 flex-col" data-testid="query.tab">
    <div
      v-if="readOnly"
      class="bg-muted text-muted-foreground border-b px-3 py-1 text-xs"
      role="status"
      data-testid="query.readOnlyBanner"
    >
      {{ t('query.readOnlyBanner') }}
    </div>
    <Toolbar :tab="controller" />
    <CommonResizablePanelGroup
      :key="orientation"
      :direction="orientation"
      class="min-h-0 flex-1"
      :data-orientation="orientation"
      data-testid="query.split"
      @layout="onLayout"
    >
      <CommonResizablePanel :default-size="payload?.split ?? 50" :min-size="10">
        <div
          class="h-full min-h-0"
          data-testid="query.editor"
          @focusin="shell.context.set('focus', 'editor')"
        >
          <SqlEditor
            v-if="controller.loaded.value"
            ref="editor"
            class="h-full"
            :model-value="controller.text.value"
            :dialect="controller.dialect()"
            :settings="editorSettings"
            :schema-provider="controller.schemaProvider"
            :error-markers="controller.errorMarkers.value"
            :keymap="editorKeymap"
            :no-statement-hint="t('query.editor.noStatement')"
            :label="t('query.editor.label')"
            @update:model-value="controller.setText($event)"
            @cursor-change="controller.setCursor($event)"
            @run="void controller.runEvent($event)"
            @format="formatTab(controller)"
          />
        </div>
      </CommonResizablePanel>
      <CommonResizableHandle with-handle data-testid="query.split.handle" />
      <CommonResizablePanel :min-size="10">
        <div class="h-full min-h-0" data-testid="query.results">
          <ResultsArea :tab="controller" />
        </div>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <PendingEditsDialog :tab-id="controller.id" />
  </div>
</template>
