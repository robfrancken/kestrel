<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { folderName, targetKey } from '../composables/target';
import { useTargetFacts } from '../composables/target-facts';
import { useRunsStore } from '../stores/runs';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import type { WorkbenchTab } from '../stores/tabs';
import { useTargetsStore, type TargetChoice } from '../stores/targets';
import { PhpEditor, type PhpEditorSettings } from './PhpEditor';
import StatusLine from './StatusLine.vue';
import Toolbar from './Toolbar.vue';

// A scratchpad's tab (run-code design §6): the toolbar, the PHP editor beside the run's output, and the status line.
// A shared scratchpad says it saves only on request.
const props = defineProps<{ tab: WorkbenchTab }>();
const { t } = useI18n();
const shell = useShell();
const settings = useSettingsStore();
const scratchpads = useScratchpadsStore();
const targets = useTargetsStore();
const runs = useRunsStore();
const failure = shallowRef<SuiteError | null>(null);

watch(
  () => refKey(props.tab.ref),
  () => {
    failure.value = null;
    scratchpads.load(props.tab.ref).catch((error: unknown) => (failure.value = toSuiteError(error)));
  },
  { immediate: true },
);

const facts = useTargetFacts(() => props.tab);
const text = computed(() => scratchpads.text(props.tab.ref));
const record = computed(() => runs.current(props.tab.id));

const editorSettings = computed<PhpEditorSettings>(() => {
  const s = settings.settings;
  return {
    fontFamily: s['editor.fontFamily'],
    fontSize: s['editor.fontSize'],
    tabSize: s['editor.tabSize'],
    lineNumbers: s['editor.lineNumbers'],
    wordWrap: s['editor.wordWrap'],
    autocomplete: s['editor.autocomplete'],
  };
});

// The Project's classes for completion; a Project the core can't list them for just has none.
const classNames = shallowRef<readonly string[]>([]);
watch(
  [() => facts.project.value?.id ?? null, () => targets.revision],
  async ([projectId]) => {
    classNames.value = projectId === null ? [] : await targets.classNames(projectId).catch(() => []);
  },
  { immediate: true },
);

/** The exception's line when it came from this scratchpad's own code (`code://<name>`). */
const errorLine = computed(() => {
  const exception = record.value?.output.exception;
  return exception?.file?.startsWith('code://') && exception.line !== null ? exception.line : null;
});

function describe(target: TargetChoice): string {
  if (target.kind === 'folder') return folderName(target.path);
  if (target.kind === 'none') return t('code.target.none');
  if (targetKey(target) === targetKey(facts.target.value) && facts.environment.value)
    return facts.environment.value.name;
  return target.environmentKey;
}
const targetLabel = computed(() => (record.value ? describe(record.value.target) : ''));

function close(): void {
  void shell.commands.execute('code.closeTab', { tabId: props.tab.id }).catch(() => undefined);
}
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="code.scratchpad">
    <div
      v-if="tab.ref.source === 'shared'"
      class="bg-surface-2 text-text-2 border-line border-b px-3 py-1 text-xs"
      role="status"
      data-testid="code.scratchpad.readOnly"
    >
      {{ t('code.scratchpad.sharedBanner') }}
    </div>
    <div v-if="failure" class="grid gap-2 p-3" data-testid="code.scratchpad.loadFailed">
      <ErrorBlock :error="failure" :title="t('code.error.load')" />
      <CommonButton
        variant="outline"
        size="sm"
        class="justify-self-start"
        data-testid="code.scratchpad.loadFailed.close"
        @click="close"
        >{{ t('code.tabs.close') }}</CommonButton
      >
    </div>
    <template v-else>
      <Toolbar
        :tab="tab"
        :target="facts.target.value"
        :project="facts.project.value"
        :environments="facts.environments.value"
        :environment="facts.environment.value"
        :info="facts.info.value"
        :laravel="facts.laravel.value"
        :rollback="facts.rollback.value"
      />
      <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1" data-testid="code.split">
        <CommonResizablePanel :default-size="55" :min-size="20">
          <div class="h-full min-h-0" data-testid="code.scratchpad.editor">
            <PhpEditor
              v-if="text !== undefined"
              :model-value="text"
              :settings="editorSettings"
              :class-names="classNames"
              :error-line="errorLine"
              :label="t('code.editor.label', { name: tab.title })"
              @update:model-value="scratchpads.editCode(tab.ref, $event)"
            />
          </div>
        </CommonResizablePanel>
        <CommonResizableHandle with-handle data-testid="code.split.handle" />
        <CommonResizablePanel :min-size="20">
          <div class="border-line flex h-full min-h-0 flex-col border-l" data-testid="code.output">
            <div class="min-h-0 flex-1" />
            <StatusLine :record="record" :starting="runs.starting(tab.id)" :target-label="targetLabel" />
          </div>
        </CommonResizablePanel>
      </CommonResizablePanelGroup>
    </template>
  </div>
</template>
