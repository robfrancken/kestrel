<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { useI18n } from 'vue-i18n';

import ProcessRow from './ProcessRow.vue';
import SiteHealth from './SiteHealth.vue';

// The Overview tab (local sites design §11.1, SITES-6, SITES-13): the processes with their state, command, port, uptime
// and restarts, then the health ladder. A folder {brand} can't serve yet says so instead of listing processes.
defineProps<{ site: Site }>();
const { t } = useI18n();
</script>

<template>
  <div class="grid content-start gap-5 px-4 py-3" data-testid="sites.overview">
    <p v-if="site.kind === 'unknown'" class="text-text-2 text-sm" data-testid="sites.empty.unknown">
      {{ t('sites.empty.unknown') }}
    </p>
    <section v-else class="grid gap-1" :aria-label="t('sites.overview.processes')">
      <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
        {{ t('sites.overview.processes') }}
      </h3>
      <ul class="divide-line-faint grid divide-y">
        <ProcessRow v-for="process in site.processes" :key="process.key" :site="site" :process="process" />
      </ul>
    </section>
    <SiteHealth :site="site" />
  </div>
</template>
