<script setup lang="ts">
import type { DeployRunSummary, DeployTarget, SuiteError } from '@suite/contracts';
import { History } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useShell } from '#app/shell/use-shell';
import { tryCore } from '../composables/context';
import { deployOff } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import DeployEmpty from './DeployEmpty.vue';
import RunRow from './RunRow.vue';

// Activity (deploy applet design §4.1): this machine's runs to the environment, newest first, a page at a time, kept
// current by deploy.run.changed; each opens its run. "Show in timeline" opens the Project timeline at the deploy
// applet's entries. The server's history from every machine is in Releases.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ctx = useShell();
const store = useTargetsStore();
const ui = useDeployUiStore();
const runs = shallowRef<DeployRunSummary[]>([]);
const next = shallowRef<string | null>(null);
const loaded = shallowRef(false);
/** The first page couldn't be read: say so, with Retry, rather than leave the tab blank. */
const loadError = shallowRef<SuiteError | null>(null);

const environment = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);
/** Why Deploy is off, said under it; null when it's on. */
const off = computed(() => {
  const key = deployOff(props.target);
  return key === null ? null : t(key, { environment: environment.value, project: store.project?.name ?? '' });
});

async function load(cursor?: string): Promise<void> {
  const projectId = store.projectId;
  if (projectId === null) return;
  const page = await tryCore(
    'deploy.error.loadRuns',
    () =>
      ctx.core.deploy.runs.list({
        projectId,
        environmentKey: props.target.environmentKey,
        ...(cursor === undefined ? {} : { cursor }),
      }),
    (error) => {
      if (cursor === undefined) loadError.value = error;
      return false;
    },
  );
  if (!page) return;
  loadError.value = null;
  runs.value = cursor === undefined ? page.runs : [...runs.value, ...page.runs];
  next.value = page.nextCursor;
  loaded.value = true;
}

watch(
  () => props.target.environmentKey,
  () => void load(),
  { immediate: true },
);
onScopeDispose(
  ctx.core.on('deploy.run.changed', ({ run }) => {
    if (run.projectId !== store.projectId || run.environmentKey !== props.target.environmentKey) return;
    const known = runs.value.some((r) => r.deployId === run.deployId);
    runs.value = known
      ? runs.value.map((r) => (r.deployId === run.deployId ? run : r))
      : [run, ...runs.value];
  }),
);

const showTimeline = (): void =>
  void ctx.commands
    .execute('shell.openTimeline', {
      projectId: store.projectId ?? undefined,
      environmentKey: props.target.environmentKey,
      payload: { filter: { applet: 'deploy', environmentKey: props.target.environmentKey } },
    })
    .catch(() => undefined);
const deploy = (): void =>
  void ctx.commands
    .execute('deploy.deploy', { environmentKey: props.target.environmentKey, payload: {} })
    .catch(() => undefined);
</script>

<template>
  <div class="flex min-h-full flex-col px-4 py-3" data-testid="deploy.activity">
    <div class="flex items-center justify-end pb-1">
      <CommonButton
        v-if="ctx.commands.exists('shell.openTimeline')"
        size="sm"
        variant="ghost"
        data-testid="deploy.activity.timeline"
        @click="showTimeline"
      >
        <History class="size-3.5" aria-hidden="true" />
        {{ t('deploy.activity.timeline') }}
      </CommonButton>
    </div>
    <EmptyState
      v-if="loadError && runs.length === 0"
      :title="t('deploy.activity.loadFailed')"
      :error="loadError"
      :retry="() => load()"
      data-testid="deploy.activity.loadFailed"
    />
    <DeployEmpty
      v-else-if="loaded && runs.length === 0"
      state="noDeploys"
      :title="t('deploy.empty.noDeploys', { environment })"
      :action="t('deploy.toolbar.deploy')"
      command-id="deploy.deploy"
      :disabled="off !== null"
      :reason="off"
      @action="deploy"
    />
    <ul v-else class="grid gap-0.5" :aria-label="t('deploy.tabs.activity')">
      <RunRow
        v-for="run in runs"
        :key="run.deployId"
        :run="run"
        @open="ui.openRun(run.deployId, run.environmentKey)"
      />
    </ul>
    <div v-if="next !== null" class="pt-2">
      <CommonButton size="sm" variant="ghost" data-testid="deploy.activity.more" @click="load(next)">{{
        t('deploy.activity.more')
      }}</CommonButton>
    </div>
  </div>
</template>
