<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's workers (plan §3.4 "Workers"): each Supervisor program {applet.deploy} manages, and how many of its
// processes run.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] =>
  (page.state?.workers ?? []).map((worker) => ({
    key: worker.program,
    title: worker.program,
    details: [
      {
        text: facts(
          t('deploy.server.workers.running', { running: worker.running, processes: worker.processes }),
          worker.environment?.environmentKey,
        ),
      },
    ],
  })),
);
</script>

<template>
  <ServerSection section="workers" :rows="rows" :empty="t('deploy.server.workers.empty')" />
</template>
