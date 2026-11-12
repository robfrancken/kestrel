<script setup lang="ts">
import type { Site, SiteDetection } from '@suite/contracts';
import { shallowRef, watch } from 'vue';
import { I18nT, useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';

// "Also served by" (local sites design §10.3, WP 13.8): the other tools serving a main site's folder, as sites.detect
// finds them, on one quiet line under the address. A URL opens in the browser through the platform's opener, which
// main checks (the core keeps only http or https URLs with a DNS name). {brand} never starts, stops or edits the other
// tool; a folder the core can't read again says nothing.
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ctx = useShell();
const managers = shallowRef<SiteDetection['managers']>([]);
watch(
  () => [props.site.id, props.site.rootPath, props.site.branch === null, props.site.missing] as const,
  async ([id, rootPath, main, missing]) => {
    managers.value = [];
    if (!main || missing) return;
    const found = await ctx.core.sites.detect({ rootPath }).catch(() => null);
    if (found && props.site.id === id) managers.value = found.managers;
  },
  { immediate: true },
);

function open(url: string): void {
  void ctx.platform.openExternal(url).catch(() => undefined);
}
</script>

<template>
  <div
    v-if="managers.length > 0"
    class="text-text-3 flex flex-wrap gap-x-3 text-xs"
    data-testid="sites.header.servedBy"
  >
    <I18nT
      v-for="manager in managers"
      :key="manager.tool"
      :keypath="manager.url === null ? 'sites.header.servedBy.only' : 'sites.header.servedBy.at'"
      tag="span"
      scope="global"
      :data-testid="`sites.header.servedBy.${manager.tool}`"
    >
      <template #tool>{{ t(`sites.otherTool.${manager.tool}`) }}</template>
      <template v-if="manager.url !== null" #url>
        <button
          type="button"
          class="focus-visible:ring-ring rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
          :data-testid="`sites.header.servedBy.${manager.tool}.url`"
          @click="open(manager.url)"
        >
          {{ manager.url }}
        </button>
      </template>
    </I18nT>
  </div>
</template>
