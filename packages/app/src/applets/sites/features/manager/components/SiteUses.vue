<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { Box, Database, Server } from '@lucide/vue';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { available, runHandoff } from '../composables/commands';
import { openDatabaseHandoff } from '../composables/handoffs';
import { siteNativeName } from '../composables/native';
import { useServicesStore } from '../stores/services';

// What the site uses (board OutSite v2): a row of pills. Its database opens in the database applet (§4.6, while that
// command exists); the Compose services and the native instances its .env points at (§8, Phase 3 plan §3.3) each show
// a dot for their state, green while up, with the state in words for screen readers and in a tooltip. The services are
// read, and polled, only while this shows; the Services tab starts and stops them.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const services = useServicesStore();

watch(
  () => props.site.id,
  (siteId) => void services.show(siteId),
  { immediate: true },
);
onBeforeUnmount(() => services.hide());

const listed = computed(() => (services.siteId === props.site.id ? services.services : null));
const openDatabase = computed(() =>
  available(openDatabaseHandoff(props.site), (id) => ctx.commands.exists(id)),
);
const branchDatabase = computed(() => props.site.branch?.database?.name ?? null);
const shown = computed(
  () =>
    openDatabase.value !== null ||
    (listed.value?.services.length ?? 0) > 0 ||
    (listed.value?.native.length ?? 0) > 0,
);

const PILL =
  'bg-background dark:bg-card text-text inline-flex h-[34px] min-w-0 items-center gap-2 rounded-[10px] px-3 shadow-[0_0_0_1px_var(--border)] [&>svg]:text-text-3 [&>svg]:size-4 [&>svg]:shrink-0';
/** A service's dot: green while it is up, amber while it is unhealthy, grey otherwise. */
const dot = (up: boolean, unhealthy = false): string =>
  unhealthy ? 'bg-warning' : up ? 'bg-success' : 'bg-text-3';
</script>

<template>
  <section v-if="shown" aria-labelledby="sites-uses" class="grid gap-2.5" data-testid="sites.overview.uses">
    <h2 id="sites-uses" class="text-text m-0 text-sm font-semibold">{{ t('sites.overview.uses') }}</h2>
    <ul role="list" class="m-0 flex list-none flex-wrap gap-2 p-0">
      <li v-if="openDatabase">
        <button
          type="button"
          :class="PILL"
          class="hover:shadow-[0_0_0_1px_var(--input)] focus-visible:ring-ring/50 outline-none focus-visible:ring-3"
          :title="t('sites.header.openDatabase')"
          data-testid="sites.header.openDatabase"
          @click="runHandoff(openDatabase)"
        >
          <Database aria-hidden="true" />{{
            branchDatabase === null
              ? t('sites.overview.database')
              : t('sites.overview.branchDatabase', { name: branchDatabase })
          }}
        </button>
      </li>
      <template v-if="listed">
        <li
          v-for="service in listed.services"
          :key="service.name"
          :class="PILL"
          :data-testid="`sites.overview.service.${service.name}`"
        >
          <Box aria-hidden="true" /><span class="truncate">{{ service.name }}</span>
          <span
            class="size-[7px] shrink-0 rounded-full"
            :class="dot(service.state === 'running', service.health === 'unhealthy')"
            :title="t(`sites.services.state.${service.health === 'unhealthy' ? 'unhealthy' : service.state}`)"
            aria-hidden="true"
          />
          <span class="sr-only">{{
            t(`sites.services.state.${service.health === 'unhealthy' ? 'unhealthy' : service.state}`)
          }}</span>
        </li>
        <li
          v-for="service in listed.native"
          :key="service.id"
          :class="PILL"
          :data-testid="`sites.overview.native.${service.id}`"
        >
          <Server aria-hidden="true" /><span class="truncate">{{ siteNativeName(t, service) }}</span>
          <span
            class="size-[7px] shrink-0 rounded-full"
            :class="dot(service.state === 'running')"
            :title="t(`sites.native.state.${service.state}`)"
            aria-hidden="true"
          />
          <span class="sr-only">{{ t(`sites.native.state.${service.state}`) }}</span>
        </li>
      </template>
    </ul>
  </section>
</template>
