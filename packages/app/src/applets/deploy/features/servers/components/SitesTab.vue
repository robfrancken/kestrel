<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's sites (plan §3.4 "Site"): each nginx site {applet.deploy} manages, with its domains, root, PHP version,
// TLS and whether it is enabled.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] =>
  (page.state?.sites ?? []).map((site) => ({
    key: site.name,
    title: facts(...site.domains) || site.name,
    details: [
      { text: site.root, code: true },
      {
        text: facts(
          site.php === null ? null : t('deploy.server.overview.phpVersion', { version: site.php }),
          t(site.tls ? 'deploy.server.sites.tls' : 'deploy.server.sites.noTls'),
          t(site.enabled ? 'deploy.server.sites.enabled' : 'deploy.server.sites.disabled'),
          site.environment?.environmentKey,
        ),
      },
    ],
  })),
);
</script>

<template>
  <ServerSection section="sites" :rows="rows" :empty="t('deploy.server.sites.empty')" />
</template>
