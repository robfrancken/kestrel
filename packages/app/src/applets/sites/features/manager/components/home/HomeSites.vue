<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { ExternalLink, Globe, Square } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import HomeCard from '#app/shell/components/home/HomeCard.vue';
import HomeCards from '#app/shell/components/home/HomeCards.vue';
import { useShell } from '#app/shell/use-shell';
import { openInBrowser } from '#app/applets/sites/features/manager/composables/commands';
import { shareActive } from '#app/applets/sites/features/manager/composables/shares';
import { homeSites, stateTone } from '#app/applets/sites/features/manager/composables/view';
import { useSitesStore } from '#app/applets/sites/features/manager/stores/sites';

// Home's Sites section (local sites design §10.5): a row card per site that serves, main and branch, with its state and
// URL, and a Shared badge while it is shared (Phase 3 plan §3.4). The card opens the site's view (sites.openSite); its
// quick actions are Open in browser and Stop.
const props = defineProps<{ navigateAway: () => void }>();
const ctx = useShell();
const { t } = useI18n();
const store = useSitesStore();
const sites = computed(() => homeSites(store.sites));

/** The site's view: the hand-off shows the applet, and Home goes even when the applet was already behind it. */
async function open(site: Site): Promise<void> {
  await ctx.commands.execute('sites.openSite', { targetId: site.id, payload: {} }).catch(() => undefined);
  props.navigateAway();
}
</script>

<template>
  <HomeCards>
    <HomeCard
      v-for="site in sites"
      :key="site.id"
      :testid="`home.card.site.${site.id}`"
      layout="row"
      @click="open(site)"
    >
      <span
        class="border-line bg-surface-3 text-text-2 flex size-[30px] shrink-0 items-center justify-center rounded-sm border"
        aria-hidden="true"
        ><Globe class="size-3.5"
      /></span>
      <span class="flex min-w-0 flex-1 flex-col gap-px">
        <span class="flex min-w-0 items-center gap-2">
          <span class="truncate font-medium" :title="site.name">{{ site.name }}</span>
          <StatusPill :tone="stateTone(site.runtime.state)" :label="t(`sites.state.${site.runtime.state}`)" />
          <StatusPill
            v-if="shareActive(site.share)"
            tone="warning"
            :label="t('sites.home.shared')"
            :data-testid="`home.card.site.${site.id}.shared`"
          />
        </span>
        <span
          v-if="site.url"
          class="text-text-3 truncate font-mono text-[calc(var(--suite-ui-font-size)*11.5/13)]"
          :title="site.url"
          >{{ site.url }}</span
        >
      </span>
      <template #actions>
        <CommonButton
          v-if="site.url"
          size="icon-xs"
          variant="ghost"
          :aria-label="t('sites.home.open', { name: site.name })"
          :title="t('sites.home.open', { name: site.name })"
          :data-testid="`home.card.site.${site.id}.open`"
          @click="openInBrowser(site)"
        >
          <ExternalLink class="size-3" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          size="icon-xs"
          variant="ghost"
          :aria-label="t('sites.home.stop', { name: site.name })"
          :title="t('sites.home.stop', { name: site.name })"
          :data-testid="`home.card.site.${site.id}.stop`"
          @click="store.stop(site.id)"
        >
          <Square class="size-3" aria-hidden="true" />
        </CommonButton>
      </template>
    </HomeCard>
  </HomeCards>
</template>
