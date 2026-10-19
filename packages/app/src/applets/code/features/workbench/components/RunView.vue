<script setup lang="ts">
import type { CodeRunRecord } from '@suite/contracts';
import {
  CommonButton,
  CommonResizableHandle,
  CommonResizablePanel,
  CommonResizablePanelGroup,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { usePhpEditorSettings } from '../composables/editor-settings';
import { openAsScratchpad, runTimeLabel } from '../composables/history';
import { useHistoryStore } from '../stores/history';
import { storedRun } from '../stores/runs';
import OutputPanel from './OutputPanel.vue';
import { PhpEditor } from './PhpEditor';
import StatusLine from './StatusLine.vue';

// A stored run in a tab of its own (code.openRun; query-lens design §6.1): its code in a read-only editor beside its
// output, read-only under a banner, and Open as scratchpad, which starts a personal scratchpad with that code in the
// run's Project and environment. A run that isn't in the history any more says so, also when it's deleted while shown.
const props = defineProps<{ runId: string }>();
const { t } = useI18n();
const history = useHistoryStore();

const stored = shallowRef<CodeRunRecord | null>(null);
const missing = shallowRef(false);
watch(
  [() => props.runId, () => history.removals],
  async ([runId]) => {
    stored.value = null;
    missing.value = false;
    const found = await history.get(runId).catch(() => null);
    if (runId !== props.runId) return;
    stored.value = found;
    missing.value = found === null;
  },
  { immediate: true },
);
const record = computed(() => (stored.value ? storedRun(stored.value) : null));

const editorSettings = usePhpEditorSettings();
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="code.runView">
    <p v-if="missing" class="text-text-2 p-3 text-sm" role="status" data-testid="code.runView.missing">
      {{ t('code.runView.missing') }}
    </p>
    <template v-else-if="stored && record">
      <div
        class="bg-surface-1 text-text-2 border-line flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1 text-xs"
        role="status"
        data-testid="code.runView.banner"
      >
        <span class="min-w-0 flex-1">
          {{ t('code.runView.banner', { time: runTimeLabel(stored.startedAt) }) }}
          <template v-if="!stored.valuesKept"> {{ t('code.history.notKeptLong') }}</template>
        </span>
        <CommonButton
          variant="outline"
          size="xs"
          class="shrink-0"
          data-testid="code.runView.openAsScratchpad"
          @click="openAsScratchpad(stored.runId)"
          >{{ t('code.runView.openAsScratchpad') }}</CommonButton
        >
      </div>
      <CommonResizablePanelGroup direction="horizontal" class="min-h-0 flex-1">
        <CommonResizablePanel :default-size="45" :min-size="20">
          <div class="h-full min-h-0" data-testid="code.runView.code">
            <PhpEditor
              :model-value="stored.code"
              :settings="editorSettings"
              read-only
              :label="t('code.runView.codeLabel')"
            />
          </div>
        </CommonResizablePanel>
        <CommonResizableHandle with-handle />
        <CommonResizablePanel :min-size="20">
          <div class="border-line flex h-full min-h-0 flex-col border-l">
            <div class="min-h-0 flex-1">
              <OutputPanel :record="record" />
            </div>
            <StatusLine :record="record" :starting="false" :target-label="stored.target" />
          </div>
        </CommonResizablePanel>
      </CommonResizablePanelGroup>
    </template>
  </div>
</template>
