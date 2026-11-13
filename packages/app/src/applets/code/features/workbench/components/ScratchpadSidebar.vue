<script setup lang="ts">
import type { CodeScratchpadRef } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import ScratchpadItem from './ScratchpadItem.vue';

// The scratchpads sidebar (run-code design §6; UI design pass, UI-5 board "ComRun"): with a Project on screen, Mine
// (its personal scratchpads), Shared in the project folder, then those in no Project; without one, those are Mine. At
// the bottom, Past runs opens the Project timeline's code entries (query-lens design amendment 4), when there is one,
// above New scratchpad.
const { t } = useI18n();
const shell = useShell();
const scratchpads = useScratchpadsStore();
const tabs = useWorkbenchTabsStore();

const project = computed(() => scratchpads.projectId);
const projectPads = computed(() => (project.value === null ? [] : scratchpads.listed));
const globalPads = computed(() => scratchpads.listed.filter((pad) => pad.projectId === null));
const shownKey = computed(() => (tabs.active ? refKey(tabs.active.ref) : null));
const isShown = (ref: CodeScratchpadRef): boolean => refKey(ref) === shownKey.value;

const HEADING = 'text-text-3 px-2 pt-3 pb-1 text-xs font-normal';
const EMPTY = 'text-text-3 px-2 py-1 text-xs';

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
    <h2 class="shrink-0 px-5 pt-5 pb-1 font-semibold">{{ t('code.sidebar.label') }}</h2>
    <div class="min-h-0 flex-1 overflow-auto px-3 pb-2">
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
      <!-- A Project is a workspace (UI design pass principle 9, UI-19): scratchpads in no Project show only there. -->
      <section v-if="project === null" data-testid="code.sidebar.section.global">
        <h3 :class="HEADING">{{ t('code.sidebar.globalAlone') }}</h3>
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
    <div class="grid shrink-0 gap-2 px-3 pt-2 pb-3">
      <button
        v-if="project !== null && hasRunLog"
        type="button"
        class="focus-visible:ring-ring text-text-2 decoration-text-2/25 hover:decoration-text-2 justify-self-start rounded-sm px-2 text-[calc(var(--suite-ui-font-size)*13/14)] underline underline-offset-3 outline-none focus-visible:ring-2"
        data-testid="code.sidebar.runLog"
        @click="runLog"
      >
        {{ t('code.sidebar.runLog') }}
      </button>
      <CommonButton variant="secondary" size="sm" data-testid="code.sidebar.new" @click="newScratchpad">{{
        t('code.command.newScratchpad')
      }}</CommonButton>
    </div>
  </aside>
</template>
