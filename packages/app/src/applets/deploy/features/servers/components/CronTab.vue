<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's cron files (plan §3.4 "Cron"): each file {applet.deploy} manages, whether it runs Laravel's scheduler,
// and its jobs as the project file wrote them.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] =>
  (page.state?.cron ?? []).map((file) => ({
    key: file.path,
    title: file.path,
    details: [
      ...(file.scheduler ? [{ text: t('deploy.server.cron.scheduler') }] : []),
      ...file.jobs.map((job) => ({ text: `${job.schedule} ${job.command}`, code: true })),
    ],
  })),
);
</script>

<template>
  <ServerSection section="cron" :rows="rows" :empty="t('deploy.server.cron.empty')" />
</template>
