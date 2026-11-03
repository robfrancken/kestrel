<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { facts, PHP_VERSIONS, type SectionRow } from '../composables/view';
import { useServerPageStore } from '../stores/page';
import ServerSection from './ServerSection.vue';

// The Server's PHP versions (plan §3.4 "PHP", DEPLOY-24), from the probe: each installed one with its FPM service and
// whether `php` runs it, with Set as CLI default and Remove (which the core refuses while a site uses it); then each
// version the PPA offers that isn't installed, with Install.
const { t } = useI18n();
const page = useServerPageStore();

const rows = computed((): SectionRow[] => {
  const installed = page.probe?.php ?? [];
  const available = PHP_VERSIONS.filter((version) => !installed.some((php) => php.version === version));
  const id = (version: string, action: string) => `deploy.server.php.${version}.${action}`;
  return [
    ...installed.map((php) => ({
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
      actions: [
        ...(php.cliDefault
          ? []
          : [
              {
                testid: id(php.version, 'cliDefault'),
                label: t('deploy.server.php.cliDefault'),
                request: { area: 'php', version: php.version, action: 'cliDefault' } as const,
              },
            ]),
        {
          testid: id(php.version, 'remove'),
          label: t('deploy.server.php.remove'),
          request: { area: 'php', version: php.version, action: 'remove' } as const,
        },
      ],
    })),
    ...available.map((version) => ({
      key: version,
      title: t('deploy.server.overview.phpVersion', { version }),
      details: [{ text: t('deploy.server.php.notInstalled') }],
      actions: [
        {
          testid: id(version, 'install'),
          label: t('deploy.server.php.install'),
          request: { area: 'php', version, action: 'install' } as const,
        },
      ],
    })),
  ];
});
</script>

<template>
  <ServerSection section="php" :rows="rows" :empty="page.probe ? '' : t('deploy.server.notRead')" />
</template>
