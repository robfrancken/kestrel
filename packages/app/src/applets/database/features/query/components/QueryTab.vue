<script setup lang="ts">
import type { KeybindingSpec } from '@suite/contracts';
import { SqlEditor, type EditorSettings, type SqlEditorApi } from '@suite/sql-editor';
import { CommonResizableHandle, CommonResizablePanel, CommonResizablePanelGroup } from '@suite/ui-kit';
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TabOf } from '../../../../../shell/types';
import { useShell } from '../../../../../shell/use-shell';
import ErrorBlock from '../../../../../shared/components/ErrorBlock.vue';
import { formatTab } from '../composables/format';
import type { QueryTabPayload } from '../composables/tab-controller';
import { queryTabs } from '../stores/query-tabs';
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

const EDITOR_COMMANDS = ['query.run', 'query.runAll', 'query.format'];
/** The user's overrides of the editor's own keys (spec 02 §9.5: command id → key, '' unbinds). */
const editorKeymap = computed(() => {
  const overrides: Record<string, KeybindingSpec | null> = settings?.settings['keymap.overrides'] ?? {};
  const platformKey = { darwin: 'mac', win32: 'win', linux: 'linux' }[shell.platform.platform] as
    'mac' | 'win' | 'linux';
  const keymap: Record<string, string> = {};
  for (const id of EDITOR_COMMANDS) {
    if (!(id in overrides)) continue;
    const spec = overrides[id];
    keymap[id] = spec ? (spec[platformKey] ?? spec.key ?? '') : '';
  }
  return Object.keys(keymap).length > 0 ? keymap : undefined;
});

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
            :keymap="editorKeymap"
            :no-statement-hint="t('query.editor.noStatement')"
            @update:model-value="controller.setText($event)"
            @cursor-change="controller.setCursor($event)"
            @run="void controller.runEvent($event)"
            @format="formatTab(controller)"
          />
        </div>
      </CommonResizablePanel>
      <CommonResizableHandle with-handle data-testid="query.split.handle" />
      <CommonResizablePanel :min-size="10">
        <div class="flex h-full min-h-0 flex-col" data-testid="query.results">
          <div v-if="controller.failure.value" class="grid gap-2 p-3" data-testid="query.runError">
            <p v-if="controller.failure.value.code === 'READ_ONLY_VIOLATION'" class="text-sm">
              {{ t('query.error.readOnly') }}
            </p>
            <ErrorBlock :error="controller.failure.value" />
          </div>
        </div>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
  </div>
</template>
