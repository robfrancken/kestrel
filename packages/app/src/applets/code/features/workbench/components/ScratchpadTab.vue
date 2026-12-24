<script setup lang="ts">
import { toSuiteError, type SuiteError } from '@suite/contracts';
import { History } from '@lucide/vue';
import {
  CommonButton,
  CommonCard,
  CommonNotice,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
} from '@suite/ui-kit';
import { computed, provide, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/context';
import { usePhpEditorSettings } from '../composables/editor-settings';
import { runTimeLabel } from '../composables/history';
import { lensMarksOf, useSlowMs } from '../composables/lens';
import { useLint } from '../composables/lint';
import { dryRunTab } from '../composables/run';
import { TAB_ACTIONS } from '../composables/tab-actions';
import { useTargetFacts } from '../composables/target-facts';
import { useHistoryStore } from '../stores/history';
import { storedRun, useRunsStore, type RunRecord } from '../stores/runs';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { DEFAULT_SPLIT, SPLIT_RANGE, useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import { sameTarget, useTargetsStore } from '../stores/targets';
import { PhpEditor, type LensMark } from './PhpEditor';
import HistoryPanel from './HistoryPanel.vue';
import OutputPanel from './OutputPanel.vue';
import { PANE_CARD } from './pane-card';
import RunDiffView from './RunDiffView.vue';
import ScratchpadHeader from './ScratchpadHeader.vue';

// A scratchpad's tab (run-code design §6; UI design pass v2, board "ComRun"): the header, then the PHP editor in a card
// above the run's result card, which starts with how the run ended (the status line).
// A shared scratchpad says it saves only on request. Query-lens design §3.1, §5.6 and amendment 5: the editor shows the
// lint's findings and the latest run's lens; a Write the environment refuses without a dry run says so here. §6.1–§6.2:
// the History panel beside the output, a stored run shown read-only in the output, and the comparison of two runs.
// The editor/result split keeps the size the user gave it with the tab, as the query tab does (the hunt of 2026-11-18).
const props = defineProps<{ tab: WorkbenchTab }>();
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const targets = useTargetsStore();
const runs = useRunsStore();
const failure = shallowRef<SuiteError | null>(null);

function load(): void {
  failure.value = null;
  scratchpads.load(props.tab.ref).catch((error: unknown) => (failure.value = toSuiteError(error)));
}
watch(() => refKey(props.tab.ref), load, { immediate: true });

const facts = useTargetFacts(() => props.tab);
const text = computed(() => scratchpads.text(props.tab.ref));
const { findings } = useLint(() => text.value);
const slowMs = useSlowMs();
const current = computed(() => runs.current(props.tab.id));
const history = useHistoryStore();
const historyOpen = shallowRef(false);
/** A stored run picked in the History panel, shown read-only until the next run or Back to the latest run. */
const viewed = shallowRef<{ record: RunRecord; valuesKept: boolean; startedAt: string } | null>(null);
/** The stored run being compared with an earlier one, in place of the output. */
const comparing = shallowRef<string | null>(null);
const record = computed(() => viewed.value?.record ?? current.value);
watch(
  () => current.value?.runId,
  () => {
    viewed.value = null;
    comparing.value = null;
  },
);
const finishedRunId = computed(() => (current.value?.finished ? current.value.runId : null));
// A stored run shown here that was just deleted goes, and the latest run shows again.
watch(
  () => history.removals,
  async () => {
    const shown = viewed.value;
    if (!shown) return;
    const still = await history.get(shown.record.runId).catch(() => null);
    if (!still && viewed.value === shown) viewed.value = null;
  },
);

async function view(runId: string): Promise<void> {
  const stored = await attempt('code.history.error.load', () => history.get(runId));
  if (!stored) return;
  comparing.value = null;
  viewed.value = {
    record: storedRun(stored, refKey(props.tab.ref)),
    valuesKept: stored.valuesKept,
    startedAt: stored.startedAt,
  };
}

const editorSettings = usePhpEditorSettings();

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

/** The gutter's marks: the latest run's only, so an older run never marks the editor. */
const lensMarks = computed<readonly LensMark[]>(() =>
  current.value ? lensMarksOf(current.value, slowMs.value) : [],
);

/**
 * The core refused the last Write here (it needs a dry run first: the safety ladder's preview rung), or the last run
 * here couldn't start.
 */
const refusal = computed(() => {
  const found = runs.refusal(props.tab.id);
  return found && sameTarget(found.target, facts.target.value) ? found : null;
});

const editor = useTemplateRef<{ revealLine(line: number): void; focus(): void }>('editor');
// A new scratchpad's editor takes the focus as soon as it has mounted.
const tabs = useWorkbenchTabsStore();

/** Keeps a moved split with the tab; the first layout, at its saved or default size, writes nothing. */
function onLayout(sizes: number[]): void {
  const editor = sizes[0];
  if (editor === undefined) return;
  const split = Math.min(SPLIT_RANGE.max, Math.max(SPLIT_RANGE.min, Math.round(editor)));
  if (split !== Math.round(props.tab.split ?? DEFAULT_SPLIT)) tabs.update(props.tab.id, { split });
}
watch(
  [editor, () => tabs.editorFocus],
  ([api, id]) => {
    if (!api || id !== props.tab.id) return;
    tabs.editorFocus = null;
    api.focus();
  },
  { immediate: true },
);
provide(TAB_ACTIONS, {
  tabId: props.tab.id,
  target: () => facts.target.value,
  revealLine: (line) => editor.value?.revealLine(line),
  dryRun: () => void dryRunTab(props.tab),
});

function close(): void {
  void shell.commands.execute('code.closeTab', { tabId: props.tab.id }).catch(() => undefined);
}
</script>

<template>
  <div
    class="page-panel flex h-full min-h-0 flex-col gap-5 overflow-y-auto pt-7 pb-6"
    data-testid="code.scratchpad"
  >
    <div v-if="failure" class="grid gap-2" data-testid="code.scratchpad.loadFailed">
      <ErrorBlock :error="failure" :title="t('code.error.load')" />
      <span class="flex gap-2">
        <CommonButton size="sm" data-testid="code.scratchpad.loadFailed.retry" @click="load">{{
          t('code.scratchpad.retry')
        }}</CommonButton>
        <CommonButton
          variant="outline"
          size="sm"
          class="justify-self-start"
          data-testid="code.scratchpad.loadFailed.close"
          @click="close"
          >{{ t('code.tabs.close') }}</CommonButton
        >
      </span>
    </div>
    <template v-else>
      <ScratchpadHeader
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
        :laravel="facts.laravel.value"
      />
      <!-- The editor and the output keep 24rem between them; a shorter window scrolls the page instead. -->
      <CommonResizablePanelGroup
        direction="vertical"
        class="min-h-96 flex-1"
        data-testid="code.split"
        @layout="onLayout"
      >
        <CommonResizablePanel :default-size="tab.split ?? DEFAULT_SPLIT" :min-size="SPLIT_RANGE.min">
          <CommonCard
            class="h-full min-h-0 gap-0 overflow-hidden py-2"
            :class="PANE_CARD"
            data-testid="code.scratchpad.editor"
          >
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
          </CommonCard>
        </CommonResizablePanel>
        <CommonResizableHandle class="my-2.5 bg-transparent" data-testid="code.split.handle" />
        <CommonResizablePanel :min-size="100 - SPLIT_RANGE.max">
          <div class="flex h-full min-h-0 gap-3" data-testid="code.output">
            <div class="flex min-w-0 flex-1 flex-col gap-3">
              <RunDiffView
                v-if="comparing"
                :key="comparing"
                :runs="history.page(tab.ref).runs"
                :initial-after="comparing"
                @close="comparing = null"
              />
              <template v-else>
                <div
                  v-if="viewed"
                  class="text-text-2 flex shrink-0 items-center gap-2 text-xs"
                  role="status"
                  data-testid="code.history.viewing"
                >
                  <span class="min-w-0 flex-1 truncate">
                    {{ t('code.history.viewing', { time: runTimeLabel(viewed.startedAt) }) }}
                    <template v-if="!viewed.valuesKept"> {{ t('code.history.notKeptLong') }}</template>
                  </span>
                  <CommonButton
                    variant="ghost"
                    size="xs"
                    class="shrink-0"
                    data-testid="code.history.latest"
                    @click="viewed = null"
                    >{{ t('code.history.latest') }}</CommonButton
                  >
                </div>
                <CommonNotice
                  v-if="refusal"
                  :tone="refusal.reason === 'failed' ? 'failed' : 'needsYou'"
                  class="shrink-0"
                  data-testid="code.refusal"
                >
                  {{
                    refusal.reason === 'failed'
                      ? refusal.text
                      : t(
                          facts.laravel.value === false
                            ? 'code.refusal.previewRequiredPlain'
                            : 'code.refusal.previewRequired',
                        )
                  }}
                  <template v-if="refusal.reason !== 'failed' && facts.laravel.value !== false" #action>
                    <CommonButton
                      variant="secondary"
                      size="sm"
                      data-testid="code.refusal.dryRun"
                      @click="dryRunTab(tab)"
                      >{{ t('code.level.dryRun') }}</CommonButton
                    >
                  </template>
                </CommonNotice>
                <div class="min-h-0 flex-1">
                  <OutputPanel
                    :record="record"
                    :environment="facts.environment.value"
                    :starting="runs.starting(tab.id)"
                  >
                    <template #actions>
                      <CommonButton
                        variant="ghost"
                        size="xs"
                        class="text-text-2 shrink-0"
                        :aria-pressed="historyOpen"
                        data-testid="code.output.history"
                        @click="historyOpen = !historyOpen"
                      >
                        <History class="size-3.5" aria-hidden="true" />
                        {{ t('code.history.label') }}
                      </CommonButton>
                    </template>
                  </OutputPanel>
                </div>
              </template>
            </div>
            <HistoryPanel
              v-if="historyOpen"
              :scratchpad="tab.ref"
              :name="tab.title"
              :finished-run-id="finishedRunId"
              @view="view"
              @compare="comparing = $event"
              @close="historyOpen = false"
            />
          </div>
        </CommonResizablePanel>
      </CommonResizablePanelGroup>
    </template>
  </div>
</template>
