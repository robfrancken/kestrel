<script setup lang="ts">
import { SERVER_SERVICE_IDS } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, serviceActions, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The services {applet.deploy} installs from Ubuntu's archive (plan §3.4 "Service", DEPLOY-26), from the probe: each
// one, installed or not, running or stopped, with the actions its state allows. Removing one keeps its data.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] => {
  const probe = page.probe;
  if (!probe) return [];
  return SERVER_SERVICE_IDS.map((id) => {
    const found = probe.services.find((s) => s.id === id);
    const state = found?.installed
      ? facts(found.version, t(found.active ? 'deploy.server.running' : 'deploy.server.stopped'))
      : t('deploy.server.services.notInstalled');
    return {
      key: id,
      title: t(`deploy.server.services.name.${id}`),
      details: [{ text: state }],
      actions: serviceActions(found).map((action) => ({
        testid: `deploy.server.service.${id}.${action}`,
        label: t(`deploy.server.services.action.${action}`),
        request: { area: 'service', service: id, action } as const,
      })),
    };
  });
});
</script>

<template>
  <ServerSection section="services" :rows="rows" :empty="page.probe ? '' : t('deploy.server.notRead')" />
</template>
