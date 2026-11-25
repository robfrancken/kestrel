<script setup lang="ts">
import type {
  CodeEnvironmentInfo,
  CodeLintFinding,
  CodeRunLevel,
  Project,
  ProjectEnvironment,
} from '@suite/contracts';
import { CopyPlus, Play, Save, SquareTerminal, TriangleAlert } from '@lucide/vue';
import {
  CommonButton,
  CommonChip,
  CommonDropdownMenuItem,
  CommonDropdownMenuSeparator,
  CommonIconTile,
  CommonNotice,
  CommonPageHeader,
  CommonPopover,
  CommonPopoverContent,
  CommonPopoverTrigger,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useShell } from '#app/shell/use-shell';
import { attempt } from '../composables/context';
import { useTabActions } from '../composables/tab-actions';
import { useRunsStore } from '../stores/runs';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import LevelControl from './LevelControl.vue';
import PlaceDialog from './PlaceDialog.vue';
import TargetLine from './TargetLine.vue';

// The scratchpad's header (run-code design §6 "Toolbar", query-lens design §8; UI design pass v2, board "ComRun"): the
// code tile, the scratchpad's name, and chips for its language (with the PHP version of its latest run) and whose it is;
// on the right the lint's findings (⚠ n, listed on click), the ··· menu (a personal scratchpad's Rename…, Save to the
// Project folder and Delete…) and Run, the one main button, which Cancel replaces while a run is going. Under it, one
// line: "Runs in" (the place dialog) and "Changes to data" (the safety level). A shared scratchpad says it saves only on
// request; once edited, Save shared file (it writes the Project folder's file) and Save as personal copy follow. What
// keeps the environment from running shows once, under that line, with Change. In a narrow pane (container queries on
// the workbench) the level's label and the keycaps go. A long name truncates, whole in its title, so Run and the ···
// stay in the window (the hunt of 2026-11-18).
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
  /** Whether the target is a Laravel app; null while unknown. */
  laravel: boolean | null;
}>();
const { t } = useI18n();
const shell = useShell();
const runs = useRunsStore();
const tabs = useWorkbenchTabsStore();
const scratchpads = useScratchpadsStore();

const actions = useTabActions();
const placeOpen = shallowRef(false);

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
const problem = computed(() => (props.info?.problem ? t(`code.target.problem.${props.info.problem}`) : null));
/**
 * Run's name says what happens to data, for screen readers and its tooltip (UI clarity audit item 58). Without Laravel's
 * database layer (plain PHP, a folder that isn't a Laravel app) nothing is committed, so a Write is just Run (hunt 7).
 */
const runName = computed(() =>
  props.level === 'write' && props.laravel === false
    ? t('code.toolbar.runAt.plain')
    : t(`code.toolbar.runAt.${props.level}`),
);
/** The PHP version the latest run used, for the language chip. */
const php = computed(() => runs.current(props.tab.id)?.finished?.php?.version ?? null);
/** A personal scratchpad's id, for its ··· menu; a shared file has none. */
const personalId = computed(() => (props.tab.ref.source === 'personal' ? props.tab.ref.scratchpadId : null));
const inProject = computed(
  () => personalId.value !== null && scratchpads.personal(personalId.value)?.projectId != null,
);

function command(commandId: string, args: unknown): void {
  void shell.commands.execute(commandId, args).catch(() => undefined);
}
const run = (commandId: string): void => command(commandId, { tabId: props.tab.id });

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
  <div class="grid grid-cols-[minmax(0,1fr)] gap-5">
    <CommonPageHeader :menu-label="t('code.toolbar.more')" class="items-center" data-testid="code.header">
      <template #lead>
        <CommonIconTile :size="40">
          <SquareTerminal aria-hidden="true" />
        </CommonIconTile>
      </template>
      <template #title>
        <span
          class="block truncate text-[calc(var(--suite-ui-font-size)*22/14)]"
          :title="tab.title"
          data-testid="code.header.name"
          >{{ tab.title }}</span
        >
      </template>
      <template #status>
        <div class="mt-1 flex flex-wrap items-center gap-2">
          <CommonChip data-testid="code.header.language">{{
            php ? t('code.header.php', { version: php }) : t('code.header.phpPlain')
          }}</CommonChip>
          <CommonChip data-testid="code.header.owner">{{
            t(shared ? 'code.header.shared' : 'code.header.mine')
          }}</CommonChip>
        </div>
        <div v-if="shared" class="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
          <p class="text-text-3 text-sm" role="status" data-testid="code.scratchpad.readOnly">
            {{ t('code.scratchpad.sharedBanner') }}
          </p>
          <template v-if="edited">
            <CommonButton
              variant="secondary"
              size="sm"
              :title="t('code.toolbar.saveHint')"
              data-testid="code.toolbar.save"
              @click="save"
            >
              <Save class="size-4" aria-hidden="true" />
              {{ t('code.toolbar.save') }}
            </CommonButton>
            <CommonButton variant="secondary" size="sm" data-testid="code.toolbar.saveCopy" @click="saveCopy">
              <CopyPlus class="size-4" aria-hidden="true" />
              {{ t('code.toolbar.saveCopy') }}
            </CommonButton>
          </template>
        </div>
      </template>
      <template #actions>
        <CommonTooltipProvider :delay-duration="400">
          <div
            ref="root"
            class="flex items-center gap-2"
            role="toolbar"
            :aria-label="t('code.toolbar.label')"
            data-testid="code.toolbar"
          >
            <CommonPopover v-if="findings.length > 0">
              <CommonPopoverTrigger as-child>
                <CommonButton
                  variant="ghost"
                  size="sm"
                  class="h-9 shrink-0 gap-0.5 px-1.5 tabular-nums"
                  :class="dangers ? 'text-danger' : 'text-warning'"
                  :aria-label="t('code.toolbar.lint', { n: findings.length }, findings.length)"
                  :title="t('code.toolbar.lint', { n: findings.length }, findings.length)"
                  data-testid="code.toolbar.lint"
                >
                  <TriangleAlert class="size-3.5" aria-hidden="true" />
                  {{ findings.length }}
                </CommonButton>
              </CommonPopoverTrigger>
              <CommonPopoverContent class="w-80 p-1" align="end" data-testid="code.toolbar.lint.list">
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
            <CommonTooltip>
              <CommonTooltipTrigger as-child>
                <CommonButton
                  v-if="!running"
                  class="shrink-0"
                  :aria-label="runName"
                  data-testid="code.toolbar.run"
                  @click="run('code.run')"
                >
                  <Play aria-hidden="true" />
                  {{ t('code.toolbar.run') }}
                  <ShortcutHint command-id="code.run" class="@max-xl:hidden" aria-hidden="true" />
                </CommonButton>
                <CommonButton
                  v-else
                  variant="secondary"
                  class="shrink-0"
                  data-testid="code.toolbar.cancel"
                  @click="run('code.cancel')"
                >
                  {{ t('code.toolbar.cancel') }}
                  <ShortcutHint command-id="code.cancel" class="@max-xl:hidden" aria-hidden="true" />
                </CommonButton>
              </CommonTooltipTrigger>
              <CommonTooltipContent class="flex items-center gap-2">
                <span>{{ running ? t('code.toolbar.cancel') : runName }}</span>
                <ShortcutHint :command-id="running ? 'code.cancel' : 'code.run'" />
              </CommonTooltipContent>
            </CommonTooltip>
          </div>
        </CommonTooltipProvider>
      </template>
      <template v-if="personalId" #menu>
        <CommonDropdownMenuItem
          data-testid="code.header.rename"
          @select="command('code.renameScratchpad', { id: personalId })"
          >{{ t('code.sidebar.rename') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuItem
          v-if="inProject"
          :title="t('code.sidebar.shareHint')"
          data-testid="code.header.saveToRepository"
          @select="command('code.saveToRepository', { id: personalId })"
          >{{ t('code.command.saveToRepository') }}</CommonDropdownMenuItem
        >
        <CommonDropdownMenuSeparator />
        <CommonDropdownMenuItem
          variant="destructive"
          data-testid="code.header.delete"
          @select="command('code.deleteScratchpad', { id: personalId })"
          >{{ t('code.sidebar.delete') }}</CommonDropdownMenuItem
        >
      </template>
    </CommonPageHeader>
    <div class="flex flex-wrap items-center gap-x-6 gap-y-2">
      <TargetLine
        :tab="tab"
        :target="target"
        :project="project"
        :environment="environment"
        :info="info"
        :laravel="laravel"
        @change="placeOpen = true"
      />
      <LevelControl
        :tab="tab"
        :target="target"
        :level="level"
        :levels="levels"
        :is-protected="isProtected"
        :environment="environment"
      />
    </div>
    <CommonNotice v-if="problem" tone="needsYou" data-testid="code.target.warning">
      {{ problem }}
      <template #action>
        <CommonButton variant="secondary" size="sm" data-testid="code.target.fix" @click="placeOpen = true">{{
          t('code.target.fix')
        }}</CommonButton>
      </template>
    </CommonNotice>
    <PlaceDialog
      v-model:open="placeOpen"
      :tab="tab"
      :target="target"
      :project="project"
      :environments="environments"
    />
  </div>
</template>
