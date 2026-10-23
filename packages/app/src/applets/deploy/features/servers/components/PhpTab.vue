<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's PHP versions (plan §3.4 "PHP"), from the probe: each with its FPM service, and the one `php` runs.
const { t } = useI18n();
const page = useServerPageStore();
const rows = computed((): SectionRow[] =>
  (page.probe?.php ?? []).map((php) => ({
    key: php.version,
    title: t('deploy.server.overview.phpVersion', { version: php.version }),
    details: [
      {
        text: facts(
          t(`deploy.server.fpm.${php.fpm}`),
          php.cliDefault ? t('deploy.server.overview.cliDefault') : null,
        ),
      },
    ],
  })),
);
</script>

<template>
  <ServerSection section="php" :rows="rows" :empty="t('deploy.server.overview.noPhp')" />
</template>
