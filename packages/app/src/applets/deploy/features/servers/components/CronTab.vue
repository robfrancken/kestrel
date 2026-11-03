<script setup lang="ts">
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useChangesOff } from '../composables/changes-off';
import { useChangesStore } from '../stores/changes';
import { useServerPageStore } from '../stores/page';
import EnvironmentCard from './EnvironmentCard.vue';
import ManagedFiles from './ManagedFiles.vue';
import ServerSection from './ServerSection.vue';

// The Server's cron (plan §3.4 "Cron", DEPLOY-27): for each linked environment, whether its project file runs
// Laravel's scheduler and its cron jobs (five numeric fields and a command line, which join the recipe's approval),
// read-only; its cron file with drift; and Review changes. Files no linked environment owns are listed after.
const { t } = useI18n();
const page = useServerPageStore();
const changes = useChangesStore();
const changesOff = useChangesOff();

const cards = computed(() =>
  (page.state?.environments ?? []).map((env) => {
    const settings = page.settingsOf(env);
    return {
      env,
      target: { projectId: env.projectId, environmentKey: env.environmentKey },
      scheduler: settings?.schedule === true,
      jobs: settings?.cron ?? [],
    };
  }),
);
</script>

<template>
  <ServerSection section="cron">
    <p v-if="cards.length === 0" class="text-text-2 text-sm" data-testid="deploy.server.cron.empty">
      {{ t('deploy.server.noEnvironments') }}
    </p>
    <EnvironmentCard
      v-for="card in cards"
      :key="`${card.env.projectId}/${card.env.environmentKey}`"
      section="cron"
      :environment="card.env"
    >
      <ul v-if="card.scheduler || card.jobs.length > 0" class="grid gap-1 text-sm">
        <li v-if="card.scheduler" class="text-text">{{ t('deploy.server.cron.scheduler') }}</li>
        <li v-for="job in card.jobs" :key="job.name" class="grid gap-0.5">
          <span class="text-text font-medium">{{ job.name }}</span>
          <code class="text-text-2 font-mono text-xs break-all">{{ `${job.schedule} ${job.command}` }}</code>
        </li>
      </ul>
      <p v-else class="text-text-2 text-sm">{{ t('deploy.server.cron.none') }}</p>
      <ManagedFiles :areas="['cron']" :environment="card.env" />
      <template #actions>
        <CommonButton
          size="sm"
          :disabled-reason="changesOff"
          :data-testid="`deploy.server.cron.${card.env.environmentKey}.apply`"
          @click="changes.reviewHere({ area: 'cron', ...card.target, action: 'apply' })"
          >{{ t('deploy.server.review') }}</CommonButton
        >
      </template>
    </EnvironmentCard>
    <ManagedFiles :areas="['cron']" :environment="null" />
  </ServerSection>
</template>
