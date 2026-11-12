<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, onBeforeUnmount, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { available, runHandoff } from '../composables/commands';
import { openDatabaseHandoff } from '../composables/handoffs';
import { siteNativeName } from '../composables/native';
import { useServicesStore } from '../stores/services';

// "What it uses" on the site page (UI-6 board "OutSite"): its database with Open in the database applet (§4.6, while
// that command exists), the Compose services and the native instances its .env points at (§8, Phase 3 plan §3.3),
// each with its state as a word. The services are read, and polled, only while this shows; the Services tab under
// "Logs, requests and details" starts and stops them.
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

const ROW = 'border-line-faint flex min-h-11 min-w-0 items-center gap-3 border-b py-2';
</script>

<template>
  <section v-if="shown" aria-labelledby="sites-uses" data-testid="sites.overview.uses">
    <h2 id="sites-uses" class="text-text-3 mb-1.5 text-[13px] font-medium">{{ t('sites.overview.uses') }}</h2>
    <div v-if="openDatabase" :class="ROW">
      <span class="min-w-0 flex-1 truncate">{{
        branchDatabase === null
          ? t('sites.overview.database')
          : t('sites.overview.branchDatabase', { name: branchDatabase })
      }}</span>
      <CommonButton
        size="sm"
        variant="link"
        class="text-text-2 h-auto px-0"
        data-testid="sites.header.openDatabase"
        @click="runHandoff(openDatabase)"
        >{{ t('sites.header.openDatabase') }}</CommonButton
      >
    </div>
    <template v-if="listed">
      <div
        v-for="service in listed.services"
        :key="service.name"
        :class="ROW"
        :data-testid="`sites.overview.service.${service.name}`"
      >
        <span class="min-w-0 flex-1 truncate">{{ service.name }}</span>
        <span class="text-text-2 shrink-0">{{
          t(`sites.services.state.${service.health === 'unhealthy' ? 'unhealthy' : service.state}`)
        }}</span>
      </div>
      <div
        v-for="service in listed.native"
        :key="service.id"
        :class="ROW"
        :data-testid="`sites.overview.native.${service.id}`"
      >
        <span class="min-w-0 flex-1 truncate">{{ siteNativeName(t, service) }}</span>
        <span class="text-text-2 shrink-0">{{ t(`sites.native.state.${service.state}`) }}</span>
      </div>
    </template>
  </section>
</template>
