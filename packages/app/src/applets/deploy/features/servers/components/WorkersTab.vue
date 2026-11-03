<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesOff } from '../composables/changes-off';
import type { SectionRow } from '../composables/view';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import EnvironmentCard from './EnvironmentCard.vue';
import ManagedFiles from './ManagedFiles.vue';
import ServerSection from './ServerSection.vue';

// The Server's workers (plan §3.4 "Workers", DEPLOY-27): for each linked environment, the project file's workers
// read-only (their command lines join the recipe's approval), the Supervisor programs running them, their files with
// drift, and Review changes and Restart. Programs no linked environment owns are listed after, read-only.
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const cards = computed(() =>
  (page.state?.environments ?? []).map((env) => ({
    env,
    target: { projectId: env.projectId, environmentKey: env.environmentKey },
    workers: page.settingsOf(env)?.workers ?? [],
    live: (page.state?.workers ?? []).filter(
      (w) =>
        w.environment?.projectId === env.projectId && w.environment.environmentKey === env.environmentKey,
    ),
  })),
);

const others = computed((): SectionRow[] =>
  (page.state?.workers ?? [])
    .filter((w) => !cards.value.some((card) => card.live.includes(w)))
    .map((w) => ({
      key: w.program,
      title: w.program,
      details: [{ text: t('deploy.server.workers.running', { running: w.running, processes: w.processes }) }],
    })),
);
</script>

<template>
  <ServerSection section="workers" :rows="others">
    <p v-if="cards.length === 0" class="text-text-2 text-sm" data-testid="deploy.server.workers.empty">
      {{ t('deploy.server.noEnvironments') }}
    </p>
    <EnvironmentCard
      v-for="card in cards"
      :key="`${card.env.projectId}/${card.env.environmentKey}`"
      section="workers"
      :environment="card.env"
    >
      <ul v-if="card.workers.length > 0" class="grid gap-1 text-sm">
        <li v-for="worker in card.workers" :key="worker.name" class="grid gap-0.5">
          <span class="text-text font-medium">
            {{ t('deploy.server.workers.worker', { name: worker.name, processes: worker.processes }) }}
          </span>
          <code class="text-text-2 font-mono text-xs break-all">{{ worker.command }}</code>
        </li>
      </ul>
      <p v-else class="text-text-2 text-sm">{{ t('deploy.server.workers.none') }}</p>
      <ul v-if="card.live.length > 0" class="grid gap-0.5 text-xs">
        <li v-for="program in card.live" :key="program.program" class="text-text-2 flex flex-wrap gap-x-2">
          <code class="font-mono">{{ program.program }}</code>
          <span>{{
            t('deploy.server.workers.running', { running: program.running, processes: program.processes })
          }}</span>
        </li>
      </ul>
      <ManagedFiles :areas="['workers']" :environment="card.env" />
      <template #actions>
        <CommonButton
          size="sm"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.workers.${card.env.environmentKey}.apply`"
          @click="changes.reviewHere({ area: 'workers', ...card.target, action: 'apply' })"
          >{{ t('deploy.server.review') }}</CommonButton
        >
        <CommonButton
          v-if="card.live.length > 0"
          size="sm"
          variant="outline"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.workers.${card.env.environmentKey}.restart`"
          @click="changes.reviewHere({ area: 'workers', ...card.target, action: 'restart' })"
          >{{ t('deploy.server.workers.restart') }}</CommonButton
        >
      </template>
    </EnvironmentCard>
    <ManagedFiles :areas="['workers']" :environment="null" />
  </ServerSection>
</template>
