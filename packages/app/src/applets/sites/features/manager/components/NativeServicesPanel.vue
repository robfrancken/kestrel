<script setup lang="ts">
import { Globe, Layers, Play, X } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { nativeName } from '../composables/native';
import { megabytes } from '../composables/runtimes';
import { useNativeStore } from '../stores/native';
import NativeServiceRow from './NativeServiceRow.vue';

// Native services (local sites Phase 3 plan §3.3; UI design pass v2, board OutNative: how many run, their data on disk
// and the sites that use them as stat tiles): one instance per kind and line for every site, on 127.0.0.1 with no
// password, from managed runtimes. Each row is a NativeServiceRow; the log of the one asked for shows below, as
// text: a service's output is untrusted, so it never renders as HTML.
const { t, locale } = useI18n();
const store = useNativeStore();
const running = computed(() => store.services.filter((service) => service.state === 'running').length);
const onDisk = computed(() =>
  megabytes(
    store.services.reduce((sum, service) => sum + (service.dataBytes ?? 0), 0),
    locale.value,
  ),
);
const siteCount = computed(() => new Set(store.services.flatMap((service) => service.usedBy)).size);
const logOf = computed(() => {
  const shown = store.log;
  const service = shown === null ? undefined : store.services.find((each) => each.id === shown.id);
  return service === undefined ? '' : nativeName(t, service);
});
</script>

<template>
  <CommonDialog v-model:open="store.open">
    <CommonDialogContent v-if="store.open" class="sm:max-w-2xl" data-testid="sites.native.panel">
      <CommonDialogHeader class="flex-row items-start gap-3 text-left">
        <CommonIconTile applet="sites" :size="40"><Layers aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle>{{ t('sites.native.title') }}</CommonDialogTitle>
          <div class="flex flex-wrap items-center gap-2">
            <CommonBadge tone="neutral" :dot="false">{{ t('sites.native.noDocker') }}</CommonBadge>
            <span class="text-text-3 text-xs">{{ t('sites.native.shared') }}</span>
          </div>
          <CommonDialogDescription class="sr-only">{{
            t('sites.native.description')
          }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>
      <p v-if="!store.loaded" class="text-text-3 text-sm" role="status">{{ t('sites.native.loading') }}</p>
      <div v-else class="-mx-1 grid max-h-[60vh] gap-3 overflow-auto px-1">
        <div class="grid grid-cols-3 gap-2" data-testid="sites.native.numbers">
          <CommonStatTile :value="running" :label="t('sites.native.running')" tone="success">
            <template #icon><Play aria-hidden="true" /></template>
          </CommonStatTile>
          <CommonStatTile :value="onDisk" :label="t('sites.native.onDisk')" tone="neutral">
            <template #icon><Layers aria-hidden="true" /></template>
          </CommonStatTile>
          <CommonStatTile :value="siteCount" :label="t('sites.native.sites')" applet="sites">
            <template #icon><Globe aria-hidden="true" /></template>
          </CommonStatTile>
        </div>
        <ul class="grid gap-2">
          <NativeServiceRow v-for="service in store.services" :key="service.id" :service="service" />
        </ul>
      </div>
      <section v-if="store.log" class="grid gap-1" :aria-label="t('sites.native.logsOf', { name: logOf })">
        <div class="flex items-center gap-2">
          <h3 class="text-text-3 text-caption font-medium tracking-wide uppercase">
            {{ t('sites.native.logsOf', { name: logOf }) }}
          </h3>
          <span v-if="store.log.truncated" class="text-text-3 text-xs">{{
            t('sites.native.truncated')
          }}</span>
          <CommonButton
            size="sm"
            variant="ghost"
            class="ml-auto h-6"
            :aria-label="t('sites.native.closeLogs', { name: logOf })"
            :title="t('sites.native.closeLogs', { name: logOf })"
            data-testid="sites.native.log.close"
            @click="store.log = null"
          >
            <X class="size-3.5" aria-hidden="true" />
          </CommonButton>
        </div>
        <pre
          role="log"
          tabindex="0"
          class="bg-surface-2 text-text-2 focus-visible:ring-ring max-h-60 overflow-auto rounded-md p-3 font-mono text-[11.5px] leading-[18px] outline-none focus-visible:ring-2"
          data-testid="sites.native.log"
          v-text="store.log.lines.length > 0 ? store.log.lines.join('\n') : t('sites.native.noLogs')"
        />
      </section>
    </CommonDialogContent>
  </CommonDialog>
</template>
