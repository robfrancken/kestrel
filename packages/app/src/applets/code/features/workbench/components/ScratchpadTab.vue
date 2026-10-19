<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import {
  CommonButton,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
} from '@suite/ui-kit';
import { computed, provide, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useSettingsStore } from '#app/shell/stores/settings';
import { useShell } from '#app/shell/use-shell';
import { gutterMarks } from '../lens';
import { formatMs } from '../composables/format';
import { runLens, useSlowMs } from '../composables/lens';
import { useLint } from '../composables/lint';
import { dryRunTab } from '../composables/run';
import { TAB_ACTIONS } from '../composables/tab-actions';
import { folderName, targetKey } from '../composables/target';
import { useTargetFacts } from '../composables/target-facts';
import { useRunsStore } from '../stores/runs';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import type { WorkbenchTab } from '../stores/tabs';
import { sameTarget, useTargetsStore, type TargetChoice } from '../stores/targets';
import { PhpEditor, type LensMark, type PhpEditorSettings } from './PhpEditor';
import HistoryMenu from './HistoryMenu.vue';
import OutputPanel from './OutputPanel.vue';
import StatusLine from './StatusLine.vue';
import Toolbar from './Toolbar.vue';

// A scratchpad's tab (run-code design §6): the toolbar, the PHP editor beside the run's output, and the status line.
// A shared scratchpad says it saves only on request. Query-lens design §3.1, §5.6 and amendment 5: the editor shows the
// lint's findings and the latest run's lens; a Write the environment refuses without a dry run says so here.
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
const { findings } = useLint(() => text.value);
const slowMs = useSlowMs();
const current = computed(() => runs.current(props.tab.id));
const history = computed(() => runs.history(refKey(props.tab.ref)));
/** A run picked from the history, shown read-only until the next run or Back to the latest run. */
const viewing = shallowRef<string | null>(null);
const record = computed(() =>
  viewing.value === null
    ? current.value
    : (history.value.find((r) => r.runId === viewing.value) ?? current.value),
);
watch(
  () => current.value?.runId,
  () => (viewing.value = null),
);
const viewed = computed(() => (viewing.value === null ? null : record.value));
const time = new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' });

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

/** The exception's line when it came from this scratchpad's own code (`code://<name>`); the latest run's only. */
const errorLine = computed(() => {
  const exception = current.value?.output.exception;
  return exception?.file?.startsWith('code://') && exception.line !== null ? exception.line : null;
});

/** One line of SQL, cut for a tooltip. */
function oneLine(sql: string): string {
  const flat = sql.replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
}

/** The gutter's marks: the latest run's only, so an older run never marks the editor. */
const lensMarks = computed<LensMark[]>(() => {
  const latest = current.value;
  if (!latest) return [];
  const lens = runLens(latest, slowMs.value);
  return [...gutterMarks(lens)].map(([line, mark]) => ({
    line,
    count: mark.count,
    warn: mark.warn,
    title: mark.queries
      .map((index) => {
        const query = lens.queries[index]?.event;
        return query ? `${oneLine(query.sql)} · ${formatMs(query.timeMs)}` : '';
      })
      .join('\n'),
  }));
});

/** The core refused the last Write here: it needs a dry run first (the safety ladder's preview rung). */
const refusal = computed(() => {
  const found = runs.refusal(props.tab.id);
  return found && sameTarget(found.target, facts.target.value) ? found : null;
});

const editor = useTemplateRef<{ revealLine(line: number): void }>('editor');
provide(TAB_ACTIONS, {
  tabId: props.tab.id,
  revealLine: (line) => editor.value?.revealLine(line),
  dryRun: () => void dryRunTab(props.tab),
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
        :level="facts.level.value"
        :levels="facts.levels.value"
        :is-protected="facts.isProtected.value"
        :findings="findings"
      >
        <template #end>
          <HistoryMenu :runs="history" @select="viewing = $event" />
        </template>
      </Toolbar>
      <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1" data-testid="code.split">
        <CommonResizablePanel :default-size="55" :min-size="20">
          <div class="h-full min-h-0" data-testid="code.scratchpad.editor">
            <PhpEditor
              v-if="text !== undefined"
              ref="editor"
              :model-value="text"
              :settings="editorSettings"
              :class-names="classNames"
              :error-line="errorLine"
              :lens-marks="lensMarks"
              :findings="findings"
              :label="t('code.editor.label', { name: tab.title })"
              @update:model-value="scratchpads.editCode(tab.ref, $event)"
            />
          </div>
        </CommonResizablePanel>
        <CommonResizableHandle with-handle data-testid="code.split.handle" />
        <CommonResizablePanel :min-size="20">
          <div class="border-line flex h-full min-h-0 flex-col border-l" data-testid="code.output">
            <div
              v-if="viewed"
              class="bg-surface-1 text-text-2 border-line flex shrink-0 items-center gap-2 border-b px-3 py-1 text-xs"
              role="status"
              data-testid="code.history.viewing"
            >
              <span class="min-w-0 flex-1 truncate">{{
                t('code.history.viewing', { time: time.format(viewed.startedAt) })
              }}</span>
              <CommonButton
                variant="ghost"
                size="xs"
                class="shrink-0"
                data-testid="code.history.latest"
                @click="viewing = null"
                >{{ t('code.history.latest') }}</CommonButton
              >
            </div>
            <div
              v-if="refusal"
              class="bg-warning-soft text-text border-line flex shrink-0 items-center gap-2 border-b px-3 py-1.5 text-xs"
              role="alert"
              data-testid="code.refusal"
            >
              <span class="min-w-0 flex-1">{{
                t(
                  facts.laravel.value === false
                    ? 'code.refusal.previewRequiredPlain'
                    : 'code.refusal.previewRequired',
                )
              }}</span>
              <CommonButton
                v-if="facts.laravel.value !== false"
                variant="outline"
                size="xs"
                class="shrink-0"
                data-testid="code.refusal.dryRun"
                @click="dryRunTab(tab)"
                >{{ t('code.refusal.dryRun') }}</CommonButton
              >
            </div>
            <div class="min-h-0 flex-1">
              <OutputPanel :record="record" :environment="facts.environment.value" />
            </div>
            <StatusLine :record="record" :starting="runs.starting(tab.id)" :target-label="targetLabel" />
          </div>
        </CommonResizablePanel>
      </CommonResizablePanelGroup>
    </template>
  </div>
</template>
