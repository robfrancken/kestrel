<script setup lang="ts">
import type { CodeScratchpadRef } from '@suite/contracts';
import { History, Plus } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { useWorkbenchUiStore } from '../stores/ui';
import ScratchpadItem from './ScratchpadItem.vue';

// The scratchpads sidebar (run-code design §6; UI design pass v2, board "ComRun"): with a Project on screen, Mine (its
// personal scratchpads) and Shared in <the Project> (the files in its folder); without one, Mine is those in no Project.
// Then History, whose Past runs shows this window's runs (UI design pass v2, board "ComHistory"), and at the foot New
// scratchpad. The lists' one column is the sidebar's width, so a long name truncates and the list never scrolls
// sideways (the hunt of 2026-11-18).
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const tabs = useWorkbenchTabsStore();
const ui = useWorkbenchUiStore();

const project = computed(() => scratchpads.projectId);
const projectPads = computed(() => (project.value === null ? [] : scratchpads.listed));
const globalPads = computed(() => scratchpads.listed.filter((pad) => pad.projectId === null));
const shownKey = computed(() => (tabs.active ? refKey(tabs.active.ref) : null));
const isShown = (ref: CodeScratchpadRef): boolean => refKey(ref) === shownKey.value;

/** The Project's name, for "Shared in <the Project>". */
const projectName = shallowRef<string | null>(null);
watch(
  project,
  async (id) => {
    projectName.value = null;
    if (id === null) return;
    const found = await shell.core.projects.get({ projectId: id }).catch(() => null);
    if (project.value === id) projectName.value = found?.name ?? null;
  },
  { immediate: true },
);

const HEADING = 'text-text-3 mx-2.5 mt-3 mb-1 text-[calc(var(--suite-ui-font-size)*11.5/14)] font-medium';
const EMPTY = 'text-text-3 px-2.5 py-1 text-xs';

function newScratchpad(): void {
  void shell.commands.execute('code.newScratchpad').catch(() => undefined);
}
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('code.sidebar.label')"
    data-testid="code.sidebar"
  >
    <h2 class="shrink-0 px-[22px] pt-5 pb-2.5 font-semibold">{{ t('code.sidebar.label') }}</h2>
    <div
      class="flex min-h-0 flex-1 flex-col gap-0.5 overflow-x-hidden overflow-y-auto px-3 pb-2"
      data-testid="code.sidebar.list"
    >
      <section v-if="project !== null" data-testid="code.sidebar.section.project">
        <h3 :class="HEADING">{{ t('code.sidebar.project') }}</h3>
        <ul class="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          <ScratchpadItem
            v-for="pad in projectPads"
            :key="pad.id"
            :scratchpad-ref="{ source: 'personal', scratchpadId: pad.id }"
            :name="pad.name"
            :active="isShown({ source: 'personal', scratchpadId: pad.id })"
            in-project
            :test-id="`code.sidebar.item.${pad.id}`"
          />
        </ul>
        <p v-if="projectPads.length === 0" :class="EMPTY">{{ t('code.sidebar.projectEmpty') }}</p>
      </section>
      <section v-if="project !== null" data-testid="code.sidebar.section.shared">
        <h3 :class="HEADING">
          {{ projectName ? t('code.sidebar.sharedIn', { project: projectName }) : t('code.sidebar.shared') }}
        </h3>
        <ul class="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          <ScratchpadItem
            v-for="file in scratchpads.list.shared"
            :key="file.fileName"
            :scratchpad-ref="{ source: 'shared', projectId: file.projectId, fileName: file.fileName }"
            :name="file.fileName"
            :active="isShown({ source: 'shared', projectId: file.projectId, fileName: file.fileName })"
            :test-id="`code.sidebar.shared.${file.fileName}`"
          />
        </ul>
        <p v-if="scratchpads.list.shared.length === 0" :class="EMPTY">{{ t('code.sidebar.sharedEmpty') }}</p>
      </section>
      <!-- A Project is a workspace (UI design pass principle 9, UI-19): scratchpads in no Project show only there. -->
      <section v-if="project === null" data-testid="code.sidebar.section.global">
        <h3 :class="HEADING">{{ t('code.sidebar.globalAlone') }}</h3>
        <ul class="grid grid-cols-[minmax(0,1fr)] gap-0.5">
          <ScratchpadItem
            v-for="pad in globalPads"
            :key="pad.id"
            :scratchpad-ref="{ source: 'personal', scratchpadId: pad.id }"
            :name="pad.name"
            :active="isShown({ source: 'personal', scratchpadId: pad.id })"
            :test-id="`code.sidebar.item.${pad.id}`"
          />
        </ul>
        <p v-if="globalPads.length === 0" :class="EMPTY">{{ t('code.sidebar.globalEmpty') }}</p>
      </section>
      <section data-testid="code.sidebar.section.history">
        <h3 :class="HEADING">{{ t('code.sidebar.history') }}</h3>
        <button
          type="button"
          class="focus-visible:ring-ring flex h-[34px] w-full items-center gap-[9px] rounded-[9px] px-2.5 text-left outline-none focus-visible:ring-2"
          :class="
            ui.pastRuns
              ? 'bg-background text-text font-medium shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:bg-surface-3'
              : 'text-text-2 hover:bg-surface-3 hover:text-text'
          "
          :aria-current="ui.pastRuns ? 'true' : undefined"
          data-testid="code.sidebar.runLog"
          @click="ui.pastRuns = true"
        >
          <History
            class="size-[15px] shrink-0"
            :class="ui.pastRuns ? 'text-accent-strong' : 'text-text-3'"
            aria-hidden="true"
          />
          <span class="min-w-0 flex-1 truncate">{{ t('code.sidebar.runLog') }}</span>
        </button>
      </section>
    </div>
    <div class="shrink-0 px-3 pt-2 pb-5">
      <CommonButton
        variant="outline"
        size="sm"
        class="w-full"
        data-testid="code.sidebar.new"
        @click="newScratchpad"
      >
        <Plus aria-hidden="true" />
        {{ t('code.command.newScratchpad') }}
      </CommonButton>
    </div>
  </aside>
</template>
