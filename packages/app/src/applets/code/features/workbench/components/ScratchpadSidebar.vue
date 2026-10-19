<script setup lang="ts">
import type { CodeScratchpadRef } from '@suite/contracts';
import { FilePlus, ScrollText } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import ScratchpadItem from './ScratchpadItem.vue';

// The scratchpads sidebar (run-code design §6): This project and Shared with a Project on screen, then Global. Under
// This project, Run log opens the Project timeline's code entries (query-lens design amendment 4), when there is one.
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const tabs = useWorkbenchTabsStore();

const project = computed(() => scratchpads.projectId);
const projectPads = computed(() =>
  project.value === null ? [] : scratchpads.list.personal.filter((pad) => pad.projectId === project.value),
);
const globalPads = computed(() => scratchpads.list.personal.filter((pad) => pad.projectId === null));
const shownKey = computed(() => (tabs.active ? refKey(tabs.active.ref) : null));
const isShown = (ref: CodeScratchpadRef): boolean => refKey(ref) === shownKey.value;

const HEADING = 'text-text-3 px-3 pt-3 pb-1 text-xs font-medium';
const EMPTY = 'text-text-3 px-3 py-1 text-xs';

function newScratchpad(): void {
  void shell.commands.execute('code.newScratchpad').catch(() => undefined);
}

const hasRunLog = computed(() => shell.commands.exists('shell.openTimeline'));
function runLog(): void {
  if (project.value !== null)
    void shell.commands.execute('code.showRunLog', { projectId: project.value }).catch(() => undefined);
}
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('code.sidebar.label')"
    data-testid="code.sidebar"
  >
    <div class="flex h-[40px] shrink-0 items-center justify-between pr-1.5 pl-3">
      <h2 class="text-text-3 text-xs font-medium">{{ t('code.sidebar.label') }}</h2>
      <CommonButton
        size="icon-xs"
        variant="ghost"
        class="text-text-2"
        :aria-label="t('code.command.newScratchpad')"
        :title="t('code.command.newScratchpad')"
        data-testid="code.sidebar.new"
        @click="newScratchpad"
      >
        <FilePlus class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <div class="min-h-0 flex-1 overflow-auto px-1.5 pb-2">
      <section v-if="project !== null" data-testid="code.sidebar.section.project">
        <h3 :class="HEADING">{{ t('code.sidebar.project') }}</h3>
        <ul>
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
        <CommonButton
          v-if="hasRunLog"
          variant="ghost"
          size="xs"
          class="text-text-2 mx-1.5 mt-1 justify-start"
          data-testid="code.sidebar.runLog"
          @click="runLog"
        >
          <ScrollText class="size-3.5" aria-hidden="true" />
          {{ t('code.sidebar.runLog') }}
        </CommonButton>
      </section>
      <section v-if="project !== null" data-testid="code.sidebar.section.shared">
        <h3 :class="HEADING">{{ t('code.sidebar.shared') }}</h3>
        <ul>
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
      <section data-testid="code.sidebar.section.global">
        <h3 :class="HEADING">{{ t('code.sidebar.global') }}</h3>
        <ul>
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
    </div>
  </aside>
</template>
