<script setup lang="ts">
import type {
  CodeEnvironmentInfo,
  CodeLintFinding,
  CodeRunLevel,
  Project,
  ProjectEnvironment,
} from '@suite/contracts';
import { CopyPlus, Play, Save, Square, TriangleAlert } from '@lucide/vue';
import {
  CommonButton,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonTooltipProvider,
} from '@suite/ui-kit';
import { computed, nextTick, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/context';
import { useTabActions } from '../composables/tab-actions';
import { useRunsStore } from '../stores/runs';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import LevelControl from './LevelControl.vue';
import TargetChip from './TargetChip.vue';
import ToolbarButton from './ToolbarButton.vue';

defineOptions({ name: 'ScratchpadToolbar' });

// The scratchpad toolbar (run-code design §6 "Toolbar", query-lens design §8): the target chip, Run (the one primary
// action, named for the level: Run read-only, Dry run, Run and commit), which Cancel replaces while a run is going,
// the safety level, and the lint's findings (⚠ n, listed on click); an edited shared scratchpad adds Save shared file
// (it writes the Project folder's file) and Save as personal copy. It stays on one line: as it narrows (container
// queries on the toolbar's own width) the keycap goes, then the levels' labels, then Run's label and some spacing;
// the chip truncates down to its minimum.
const props = defineProps<{
  tab: WorkbenchTab;
  target: TargetChoice;
  project: Project | null;
  environments: readonly CodeEnvironmentInfo[];
  environment: ProjectEnvironment | null;
  info: CodeEnvironmentInfo | null;
  level: CodeRunLevel;
  levels: readonly CodeRunLevel[];
  isProtected: boolean;
  findings: readonly CodeLintFinding[];
}>();
const { t } = useI18n();
const shell = useShell();
const runs = useRunsStore();
const tabs = useWorkbenchTabsStore();
const scratchpads = useScratchpadsStore();

const actions = useTabActions();

const root = useTemplateRef<HTMLElement>('root');
const running = computed(() => runs.running(props.tab.id));
// Cancel takes Run's place while a run is going: the focus moves with it, so the keyboard never loses its place.
watch(running, async (now) => {
  const focused = document.activeElement?.closest(
    '[data-testid="code.toolbar.run"], [data-testid="code.toolbar.cancel"]',
  );
  if (!focused || !root.value?.contains(focused)) return;
  await nextTick();
  root.value
    .querySelector<HTMLElement>(`[data-testid="${now ? 'code.toolbar.cancel' : 'code.toolbar.run'}"]`)
    ?.focus();
});
const shared = computed(() => (props.tab.ref.source === 'shared' ? props.tab.ref : null));
const edited = computed(() => shared.value !== null && scratchpads.dirty(shared.value));
const dangers = computed(() => props.findings.some((finding) => finding.severity === 'danger'));

function run(commandId: string): void {
  void shell.commands.execute(commandId, { tabId: props.tab.id }).catch(() => undefined);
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
      ref="root"
      class="border-line @container flex h-11 shrink-0 items-center gap-0.5 overflow-hidden border-b px-2 @sm:gap-1 @sm:px-3 @md:gap-1.5 @xl:gap-2"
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
        v-if="!running"
        :label="t(`code.toolbar.runAt.${level}`)"
        :icon="Play"
        command-id="code.run"
        primary
        label-class="@max-xs:sr-only"
        keycap-class="@max-2xl:hidden"
        data-testid="code.toolbar.run"
        @click="run('code.run')"
      />
      <ToolbarButton
        v-else
        :label="t('code.toolbar.cancel')"
        :icon="Square"
        command-id="code.cancel"
        label-class="@max-xs:sr-only"
        keycap-class="@max-2xl:hidden"
        data-testid="code.toolbar.cancel"
        @click="run('code.cancel')"
      />
      <LevelControl
        :tab="tab"
        :target="target"
        :level="level"
        :levels="levels"
        :is-protected="isProtected"
        :environment="environment"
      />
      <CommonPopover v-if="findings.length > 0">
        <CommonPopoverTrigger as-child>
          <CommonButton
            variant="ghost"
            size="sm"
            class="h-[30px] shrink-0 gap-0.5 px-1 text-xs tabular-nums has-[>svg]:px-1"
            :class="dangers ? 'text-danger' : 'text-warning'"
            :aria-label="t('code.toolbar.lint', { n: findings.length }, findings.length)"
            :title="t('code.toolbar.lint', { n: findings.length }, findings.length)"
            data-testid="code.toolbar.lint"
          >
            <TriangleAlert class="size-3.5" aria-hidden="true" />
            {{ findings.length }}
          </CommonButton>
        </CommonPopoverTrigger>
        <CommonPopoverContent class="w-80 p-1" align="start" data-testid="code.toolbar.lint.list">
          <p class="text-text-3 px-2 py-1 text-xs">{{ t('code.lintList.note') }}</p>
          <ul class="grid">
            <li v-for="(finding, index) in findings" :key="index">
              <CommonButton
                variant="ghost"
                size="sm"
                class="h-auto w-full justify-start gap-2 px-2 py-1 text-left text-xs whitespace-normal"
                :data-testid="`code.toolbar.lint.${index}`"
                @click="actions?.revealLine(finding.line)"
              >
                <TriangleAlert
                  class="size-3.5 shrink-0"
                  :class="finding.severity === 'danger' ? 'text-danger' : 'text-warning'"
                  aria-hidden="true"
                />
                <span class="text-text-3 shrink-0 tabular-nums">{{
                  t('code.lintList.line', { line: finding.line })
                }}</span>
                <span class="text-text min-w-0">{{ t(`code.lint.${finding.rule}`) }}</span>
              </CommonButton>
            </li>
          </ul>
        </CommonPopoverContent>
      </CommonPopover>
      <template v-if="edited">
        <CommonButton
          variant="outline"
          size="sm"
          class="h-[30px] shrink-0"
          :title="t('code.toolbar.saveHint')"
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
