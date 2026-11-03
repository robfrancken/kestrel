<script setup lang="ts">
import type { Site, SiteBranch } from '@suite/contracts';
import { Folder, GitBranch, GitCommitHorizontal, History, RotateCcw, ScrollText, Trash2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { RUN_LOG, stepTitle } from '../composables/branch';
import { available, runHandoff } from '../composables/commands';
import { runsHandoff } from '../composables/handoffs';
import { useBranchStore } from '../stores/branch';
import { useManagerUiStore } from '../stores/ui';

// A branch site's line under its header (local sites design §9.3, §11.1): the branch (and the ref it was fetched
// from, for a pull request), the commit it serves, its worktree, and where its last run stopped when it didn't finish;
// then its runs on the Project's timeline (while the timeline is there), and Reset database and Remove, each through
// its plan. Branch and ref text can come from a pull request: it renders as text.
const props = defineProps<{ site: Site; branch: SiteBranch }>();
const { t } = useI18n();
const ctx = useShell();
const runs = useBranchStore();
const ui = useManagerUiStore();
const timeline = computed(() => available(runsHandoff(props.site), (id) => ctx.commands.exists(id)));

const fetchedRef = computed(() =>
  props.branch.ref === `refs/heads/${props.branch.name}` ? null : props.branch.ref,
);
/** The last run, unless it finished: a run going, failed or cancelled says at which step. */
const run = computed(() => (props.branch.run?.state === 'done' ? null : props.branch.run));
// Why Reset and Remove are off (UI clarity, pass 2): their tooltip says so.
const runningWhy = computed(() =>
  run.value?.state === 'running' ? t('sites.branch.line.why.running') : undefined,
);
const runStep = computed(() => {
  const step = run.value?.step ?? '';
  return stepTitle({ id: step, title: step }, 'create', t);
});
/** This window applied that run, so its dialog can show the progress again. */
const ours = computed(() => run.value !== null && runs.run?.runId === run.value.runId);
</script>

<template>
  <section
    class="border-line text-text-2 flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b px-4 py-2 text-xs"
    :aria-label="t('sites.branch.line.label')"
    data-testid="sites.branch.line"
  >
    <span class="flex min-w-0 items-center gap-1" data-testid="sites.branch.line.branch">
      <GitBranch class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      <span class="sr-only">{{ t('sites.branch.line.branch') }}</span>
      <span class="truncate font-mono">{{ branch.name }}</span>
      <span v-if="fetchedRef" class="text-text-3 truncate font-mono">{{ fetchedRef }}</span>
    </span>
    <span
      class="flex min-w-0 items-center gap-1"
      :title="branch.head.sha"
      data-testid="sites.branch.line.head"
    >
      <GitCommitHorizontal class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      <span class="sr-only">{{ t('sites.branch.line.head') }}</span>
      <span class="font-mono">{{ branch.head.sha.slice(0, 7) }}</span>
      <span class="truncate">{{ branch.head.subject }}</span>
    </span>
    <span
      class="flex min-w-0 items-center gap-1"
      :title="branch.worktreePath"
      data-testid="sites.branch.line.worktree"
    >
      <Folder class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
      <span class="sr-only">{{ t('sites.branch.line.worktree') }}</span>
      <span class="truncate font-mono">{{ branch.worktreePath }}</span>
    </span>
    <span v-if="run" class="flex items-center gap-1.5">
      <span
        :class="run.state === 'failed' ? 'text-danger' : 'text-text-2'"
        :data-state="run.state"
        data-testid="sites.branch.line.run"
        >{{ t(`sites.branch.line.run.${run.state}`, { step: runStep }) }}</span
      >
      <CommonButton
        v-if="ours"
        size="xs"
        variant="ghost"
        data-testid="sites.branch.line.showRun"
        @click="runs.reopen()"
        >{{ t('sites.branch.line.showRun') }}</CommonButton
      >
      <CommonButton
        v-else
        size="xs"
        variant="ghost"
        data-testid="sites.branch.line.log"
        @click="ui.showLog(site.id, RUN_LOG)"
      >
        <ScrollText class="size-3" aria-hidden="true" />
        {{ t('sites.branch.showLog') }}
      </CommonButton>
    </span>
    <span class="ml-auto flex shrink-0 items-center gap-1">
      <CommonButton
        v-if="timeline"
        size="xs"
        variant="ghost"
        data-testid="sites.branch.line.timeline"
        @click="runHandoff(timeline)"
      >
        <History class="size-3" aria-hidden="true" />
        {{ t('sites.branch.line.timeline') }}
      </CommonButton>
      <CommonButton
        v-if="branch.database"
        size="xs"
        variant="ghost"
        :disabled="run?.state === 'running'"
        :title="runningWhy"
        data-testid="sites.branch.line.reset"
        @click="runs.openSite('resetDatabase', site.id)"
      >
        <RotateCcw class="size-3" aria-hidden="true" />
        {{ t('sites.branch.line.reset') }}
      </CommonButton>
      <CommonButton
        size="xs"
        variant="ghost"
        :disabled="run?.state === 'running'"
        :title="runningWhy"
        data-testid="sites.branch.line.remove"
        @click="runs.openSite('remove', site.id)"
      >
        <Trash2 class="size-3" aria-hidden="true" />
        {{ t('sites.branch.line.remove') }}
      </CommonButton>
    </span>
  </section>
</template>
