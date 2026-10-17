<script setup lang="ts">
import type { CodeEnvironmentInfo, Project, ProjectEnvironment } from '@suite/contracts';
import { CopyPlus, Play, Save, Square } from '@lucide/vue';
import { CommonButton, CommonLabel, CommonSwitch, CommonTooltipProvider } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/context';
import { targetKey } from '../composables/target';
import { useRunsStore } from '../stores/runs';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import TargetChip from './TargetChip.vue';
import ToolbarButton from './ToolbarButton.vue';

defineOptions({ name: 'ScratchpadToolbar' });

// The scratchpad toolbar (run-code design §6 "Toolbar"): the target chip, Run (the one primary action), Cancel while a
// run is going, and the rollback toggle with its note; an edited shared scratchpad adds Save and Save as personal
// copy. It stays on one line: the chip and the note truncate first.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environments: readonly CodeEnvironmentInfo[];
  environment: ProjectEnvironment | null;
  info: CodeEnvironmentInfo | null;
  laravel: boolean | null;
  rollback: boolean;
}>();
const { t } = useI18n();
const shell = useShell();
const runs = useRunsStore();
const tabs = useWorkbenchTabsStore();
const scratchpads = useScratchpadsStore();

const running = computed(() => runs.running(props.tab.id));
const plainPhp = computed(() => props.laravel === false);
const shared = computed(() => (props.tab.ref.source === 'shared' ? props.tab.ref : null));
const edited = computed(() => shared.value !== null && scratchpads.dirty(shared.value));
const switchId = computed(() => `code-rollback-${props.tab.id}`);

function run(commandId: string): void {
  void shell.commands.execute(commandId, { tabId: props.tab.id }).catch(() => undefined);
}

function setRollback(on: boolean): void {
  tabs.update(props.tab.id, { rollback: { on, for: targetKey(props.target) } });
}

async function save(): Promise<void> {
  const ref = shared.value;
  if (ref) await attempt('code.error.saveShared', () => scratchpads.saveShared(ref));
}

async function saveCopy(): Promise<void> {
  const ref = shared.value;
  if (!ref) return;
  const copy = await attempt('code.error.create', () => scratchpads.saveAsPersonalCopy(ref));
  if (copy) tabs.update(props.tab.id, { ref: personalRef(copy.id), title: copy.name });
}
</script>

<template>
  <CommonTooltipProvider :delay-duration="400">
    <div
      class="border-line flex h-11 shrink-0 items-center gap-2 overflow-hidden border-b px-3"
      role="toolbar"
      :aria-label="t('code.toolbar.label')"
      data-testid="code.toolbar"
    >
      <TargetChip
        :tab="tab"
        :target="target"
        :project="project"
        :environments="environments"
        :environment="environment"
        :info="info"
      />
      <ToolbarButton
        :label="t('code.toolbar.run')"
        :icon="Play"
        command-id="code.run"
        primary
        :disabled="running"
        data-testid="code.toolbar.run"
        @click="run('code.run')"
      />
      <ToolbarButton
        :label="t('code.toolbar.cancel')"
        :icon="Square"
        command-id="code.cancel"
        :disabled="!running"
        data-testid="code.toolbar.cancel"
        @click="run('code.cancel')"
      />
      <div class="flex min-w-0 items-center gap-2">
        <CommonSwitch
          :id="switchId"
          :model-value="rollback"
          :disabled="plainPhp"
          :aria-describedby="`${switchId}-note`"
          data-testid="code.toolbar.rollback"
          @update:model-value="setRollback"
        />
        <CommonLabel :for="switchId" class="shrink-0 text-xs whitespace-nowrap">{{
          t('code.toolbar.rollback')
        }}</CommonLabel>
        <span
          :id="`${switchId}-note`"
          class="text-text-3 min-w-0 truncate text-xs"
          :title="t('code.rollback.note')"
          data-testid="code.toolbar.rollback.note"
          >{{ t('code.rollback.note') }}</span
        >
      </div>
      <template v-if="edited">
        <CommonButton
          variant="outline"
          size="sm"
          class="h-[30px] shrink-0"
          data-testid="code.toolbar.save"
          @click="save"
        >
          <Save class="size-4" aria-hidden="true" />
          {{ t('code.toolbar.save') }}
        </CommonButton>
        <CommonButton
          variant="outline"
          size="sm"
          class="h-[30px] shrink-0"
          data-testid="code.toolbar.saveCopy"
          @click="saveCopy"
        >
          <CopyPlus class="size-4" aria-hidden="true" />
          {{ t('code.toolbar.saveCopy') }}
        </CommonButton>
      </template>
      <div class="ml-auto flex shrink-0 items-center gap-2">
        <slot name="end" />
      </div>
    </div>
  </CommonTooltipProvider>
</template>
