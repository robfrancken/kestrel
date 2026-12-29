<script setup lang="ts">
import { SqlEditor, type EditorSettings, type ExCommandEvent, type SqlEditorApi } from '@suite/sql-editor';
import {
  CommonCard,
  CommonNotice,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
} from '@suite/ui-kit';
import { computed, onBeforeUnmount, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import type { TabOf } from '#app/shell/types';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { handOffAiKey } from '../composables/ai-key';
import { editorKeymapFor } from '../composables/editor-keys';
import { formatTab } from '../composables/format';
import { reservedKeys } from '../composables/reserved-keys';
import { completionSnippets } from '../composables/snippets';
import type { QueryTabPayload } from '../composables/tab-controller';
import { queryTabs } from '../stores/query-tabs';
import PendingEditsDialog from '../editing/PendingEditsDialog.vue';
import FileBanner from '../files/components/FileBanner.vue';
import FileBar from '../files/components/FileBar.vue';
import HandoffBanner from './HandoffBanner.vue';
import { PANE_CARD } from './pane-card';
import QueryHeader from './QueryHeader.vue';
import ResultsArea from './ResultsArea.vue';
import Toolbar from './Toolbar.vue';

// The query tab (WP 2.3 items 1–2): the page header (UI-4b: its name, where it runs, Run and the ··· menu), a
// read-only notice, the toolbar, a file tab's bar and banners (database 1.x §6.1), a hand-off's banner (code C8b), and
// the editor over the results (their status line first) in a split whose size persists in the tab payload. UI-21
// (board NebQuery): the editor and the results each sit in a card.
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

/** The snippets library's prefixes for this tab's connection (WP 5.13). */
const snippets = computed(() =>
  completionSnippets(settings?.settings['snippets.library'] ?? [], props.tab.connectionId),
);

/** Vim or default keys (WP 10.3); in Vim mode the app keeps its commands' chords (spec E8). */
const keyBindings = computed(() => settings?.settings['editor.keyBindings'] ?? 'default');
const internal = useShellInternal();
// The tab's name as the strip shows it: "Query 3" in the interface language, a file's or the user's name as it is.
const tabType = computed(() => internal.registry.tabTypes.get(props.tab.type));
const title = computed(() => tabType.value?.title(props.tab) ?? props.tab.title);
const titleIsName = computed(() => tabType.value?.titleIsName?.(props.tab) ?? false);
const appKeys = reservedKeys(internal);
// The result views other features contribute (WP 5.15); views no feature registers any more leave the tab's payload.
const resultViews = internal.registry.resultViews;
controller?.resultViews.retain(new Set(resultViews.map((v) => v.id)));
const editorReservedKeys = computed(() => (keyBindings.value === 'vim' ? appKeys.value : []));

/** Vim's :w saves and :q closes the tab, with the usual prompts; :wq and :x close only once the save went through. */
async function onExCommand({ name }: ExCommandEvent): Promise<void> {
  // The editor has the focus, so its tab is the active one.
  const close = (): Promise<unknown> => shell.commands.execute('app.closeTab').catch(() => undefined);
  if (name === 'quit') {
    await close();
    return;
  }
  const saved = await shell.commands.execute('query.save', { tabId: props.tab.id }).catch(() => null);
  // A failed or cancelled save resolves to nothing, and so does an untitled tab handed to the saved-queries dialog:
  // the tab stays open.
  if (name === 'writeQuit' && saved) await close();
}

/** The AI suggestion's labels (WP 5.17), as CodeMirror phrases. */
const phrases = computed(() => ({
  'AI suggestion': t('query.ai.suggestion'),
  Accept: t('query.ai.accept'),
  Reject: t('query.ai.reject'),
  Retry: t('query.ai.retry'),
}));

const editor = useTemplateRef<SqlEditorApi>('editor');
const onEditorKey = (event: KeyboardEvent): void => {
  if (controller) handOffAiKey(event, internal, controller.editor.value, controller.id);
};
watch(editor, (api) => controller?.attachEditor(api ?? null));
onBeforeUnmount(() => controller?.attachEditor(null));

function onLayout(sizes: number[]): void {
  const first = sizes[0];
  if (controller && first !== undefined && Math.round(first) !== payload.value?.split)
    controller.setSplit(Math.round(first));
}
</script>

<template>
  <div v-if="controller" class="flex h-full min-h-0 flex-col overflow-y-auto" data-testid="query.tab">
    <QueryHeader :tab="controller" :title="title" :title-is-name="titleIsName" />
    <CommonNotice v-if="readOnly" class="mx-8 mb-1" data-testid="query.readOnlyBanner">
      {{ t('query.readOnlyBanner') }}
    </CommonNotice>
    <Toolbar :tab="controller" />
    <FileBar :tab="controller" />
    <FileBanner :tab="controller" />
    <HandoffBanner :tab="controller" />
    <CommonResizablePanelGroup
      :key="orientation"
      :direction="orientation"
      class="min-h-80 flex-1 px-8 pb-6"
      :data-orientation="orientation"
      data-testid="query.split"
      @layout="onLayout"
    >
      <CommonResizablePanel :default-size="payload?.split ?? 50" :min-size="10">
        <CommonCard
          :class="['h-full min-h-0 gap-0 overflow-hidden py-2', PANE_CARD]"
          data-testid="query.editor"
          @focusin="shell.context.set('focus', 'editor')"
          @keydown.capture="onEditorKey"
        >
          <SqlEditor
            v-if="controller.loaded.value"
            ref="editor"
            class="h-full"
            :model-value="controller.text.value"
            :dialect="controller.dialect()"
            :settings="editorSettings"
            :schema-provider="controller.schemaProvider"
            :snippets="snippets"
            :error-markers="controller.errorMarkers.value"
            :keymap="editorKeymap"
            :key-bindings="keyBindings"
            :reserved-keys="editorReservedKeys"
            :no-statement-hint="t('query.editor.noStatement')"
            :label="t('query.editor.label')"
            :phrases="phrases"
            :ai-marks="controller.aiMarks()"
            @update:model-value="controller.setText($event)"
            @cursor-change="controller.setCursor($event)"
            @run="void controller.runEvent($event)"
            @format="formatTab(controller)"
            @ex-command="void onExCommand($event)"
          />
        </CommonCard>
      </CommonResizablePanel>
      <CommonResizableHandle
        with-handle
        :class="orientation === 'vertical' ? 'my-1.5' : 'mx-1.5'"
        class="bg-transparent"
        data-testid="query.split.handle"
      />
      <CommonResizablePanel :min-size="10">
        <CommonCard
          :class="['h-full min-h-0 gap-0 overflow-hidden py-0', PANE_CARD]"
          data-testid="query.results"
        >
          <ResultsArea :tab="controller" :views="resultViews" />
        </CommonCard>
      </CommonResizablePanel>
    </CommonResizablePanelGroup>
    <PendingEditsDialog :tab-id="controller.id" />
  </div>
</template>
