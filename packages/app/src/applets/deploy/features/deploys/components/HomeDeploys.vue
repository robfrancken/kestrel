<script setup lang="ts">
import type { DeployRunSummary } from '@suite/contracts';
import { Rocket } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { homeAge, useNow } from '#app/shell/components/home/age';
import { useShell } from '#app/shell/use-shell';
import { runTone, shortSha } from '../composables/view';
import { useRecentDeploysStore } from '../stores/recent';

// Home's Recent deploys (deploy Phase 2 plan §3.9, DEPLOY-20): a row card per run, newest first, with its environment
// pill, Project · environment, branch@sha, state and age. A card opens its run (deploy.openDeploy).
const props = defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useRecentDeploysStore();
const now = useNow();

const revision = (run: DeployRunSummary): string => {
  const sha = shortSha(run.sha);
  const ref = run.branch ?? '';
  return sha === '' ? ref : ref === '' ? sha : `${ref}@${sha}`;
};

const rows = computed(() =>
  store.runs.map((run) => {
    const project = store.projects.get(run.projectId);
    return {
      run,
      project: project?.name ?? run.projectId,
      environment: project?.environments.find((env) => env.key === run.environmentKey) ?? null,
      revision: revision(run),
    };
  }),
);

const age = (run: DeployRunSummary): string =>
  homeAge(run.startedAt, now.value, 'short', {
    now: t('shell.home.age.now'),
    yesterday: t('shell.home.age.yesterday'),
  });

async function open(run: DeployRunSummary): Promise<void> {
  await ctx.commands
    .execute('deploy.openDeploy', {
      projectId: run.projectId,
      environmentKey: run.environmentKey,
      payload: { deployId: run.deployId },
    })
    .catch(() => undefined);
  props.navigateAway();
}
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="row in rows"
      :key="row.run.deployId"
      :testid="`home.card.deploy.${row.run.deployId}`"
      layout="row"
      @click="open(row.run)"
    >
      <span
        class="border-line bg-surface-3 text-text-2 flex size-[30px] shrink-0 items-center justify-center rounded-sm border"
        aria-hidden="true"
        ><Rocket class="size-3.5"
      /></span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="flex min-w-0 items-center gap-2">
          <EnvironmentBadge
            v-if="row.environment"
            :environment="row.environment.tag"
            :label="row.environment.name"
          />
          <span class="truncate font-medium">{{
            t('deploy.home.where', {
              project: row.project,
              environment: row.environment?.name ?? row.run.environmentKey,
            })
          }}</span>
          <StatusPill :tone="runTone(row.run.state)" :label="t(`deploy.state.${row.run.state}`)" />
        </span>
        <span class="text-text-3 flex min-w-0 gap-2 text-[calc(var(--suite-ui-font-size)*11.5/13)]">
          <span class="truncate font-mono">{{ row.revision }}</span>
          <span class="ml-auto shrink-0 tabular-nums">{{ age(row.run) }}</span>
        </span>
      </span>
    </HomeCard>
  </HomeCards>
</template>
