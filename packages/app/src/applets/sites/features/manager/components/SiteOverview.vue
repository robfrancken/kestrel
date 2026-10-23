<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import { useManagerUiStore } from '../stores/ui';
import ProcessRow from './ProcessRow.vue';
import SiteHealth from './SiteHealth.vue';

// The Overview tab (local sites design §11.1, SITES-6, SITES-13): the processes with their state, command, port, uptime
// and restarts, then the health ladder. A folder {brand} can't serve yet, with no process of the user's own either,
// says so instead of listing processes, and offers Add a process (§11.2).
defineProps<{ site: Site }>();
const { t } = useI18n();
const ui = useManagerUiStore();
</script>

<template>
  <div class="grid content-start gap-5 px-4 py-3" data-testid="sites.overview">
    <div
      v-if="site.kind === 'unknown' && site.processes.length === 0"
      class="grid justify-items-start gap-2"
      data-testid="sites.empty.unknown"
    >
      <p class="text-text-2 text-sm">{{ t('sites.empty.unknown') }}</p>
      <CommonButton size="sm" data-testid="sites.empty.addProcess" @click="ui.addProcess(site.id)">{{
        t('sites.process.addTitle')
      }}</CommonButton>
    </div>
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
