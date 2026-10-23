<script setup lang="ts">
import { SERVER_SERVICE_IDS } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The services {applet.deploy} installs from Ubuntu's archive (plan §3.4 "Service"), from the probe: each one,
// installed or not, running or stopped.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] => {
  const probe = page.probe;
  if (!probe) return [];
  return SERVER_SERVICE_IDS.map((id) => {
    const found = probe.services.find((s) => s.id === id);
    const state = !found?.installed
      ? t('deploy.server.services.notInstalled')
      : facts(found.version, t(found.active ? 'deploy.server.running' : 'deploy.server.stopped'));
    return { key: id, title: t(`deploy.server.services.name.${id}`), details: [{ text: state }] };
  });
});
</script>

<template>
  <ServerSection section="services" :rows="rows" :empty="t('deploy.server.overview.noServices')" />
</template>
