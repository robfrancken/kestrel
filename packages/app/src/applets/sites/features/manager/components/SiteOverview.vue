<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { copyUrl } from '../composables/commands';
import { isActive } from '../composables/view';
import { checksPassing, shownChecks } from '../composables/health';
import { useHealthStore } from '../stores/health';
import { useManagerUiStore } from '../stores/ui';
import ProcessRow from './ProcessRow.vue';
import AlsoServedBy from './AlsoServedBy.vue';
import SiteHealth from './SiteHealth.vue';
import SiteNotice from './SiteNotice.vue';
import SiteNumbers from './SiteNumbers.vue';
import SiteUses from './SiteUses.vue';

// The site's Overview (local sites design §11.1, SITES-6, SITES-13; board OutSite v2): the other tools serving the
// folder and the page's one notice, its request numbers, its
// processes as a grid of cards, then what it uses as a row of pills, then one quiet line: the direct loopback address (click to copy, §7.2) and
// "N checks pass", which shows the health ladder. A folder {brand} can't serve yet, with no process of the user's own
// either, says so instead of listing processes, and offers Add a process (§11.2). "What's running" heads the processes
// only while something runs (hunt 7).
const props = defineProps<{ site: Site }>();
const { t } = useI18n();
const ui = useManagerUiStore();
const health = useHealthStore();
const showChecks = shallowRef(false);
const running = computed(() => isActive(props.site.runtime.state));

const direct = computed(() =>
  props.site.directUrl !== null && props.site.directUrl !== props.site.url ? props.site.directUrl : null,
);
const passing = computed(() =>
  health.siteId === props.site.id ? checksPassing(shownChecks(health.checks, props.site.kind)) : null,
);
const passingText = computed(() => {
  const count = passing.value;
  if (count === null || count.total === 0) return null;
  return count.ok === count.total
    ? t('sites.overview.checksPass', { n: count.total }, count.total)
    : t('sites.overview.checksSome', { ok: count.ok, total: count.total });
});

const LINK =
  'focus-visible:ring-ring text-text-2 decoration-text-3 hover:text-text rounded-sm underline underline-offset-3 outline-none focus-visible:ring-2';
</script>

<template>
  <div class="grid content-start gap-5" data-testid="sites.overview">
    <!-- The page's problems show once, here under the tabs (board OutSite v2), not over every tab. -->
    <AlsoServedBy :site="site" />
    <SiteNotice :site="site" />
    <SiteNumbers :site="site" />
    <div
      v-if="site.kind === 'unknown' && site.processes.length === 0"
      class="grid justify-items-start gap-2"
      data-testid="sites.empty.unknown"
    >
      <p class="text-text-2">{{ t('sites.empty.unknown') }}</p>
      <CommonButton size="sm" data-testid="sites.empty.addProcess" @click="ui.addProcess(site.id)">{{
        t('sites.process.addTitle')
      }}</CommonButton>
    </div>
    <section v-else :aria-labelledby="running ? 'sites-running' : undefined" class="grid gap-2.5">
      <h2
        v-if="running"
        id="sites-running"
        class="text-text m-0 text-sm font-semibold"
        data-testid="sites.overview.processes.title"
      >
        {{ t('sites.overview.processes') }}
      </h2>
      <!-- Cards of one width, in columns (board OutSite v2): a wrapping row stretched a last card across the panel. -->
      <ul role="list" class="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(320px,1fr))] gap-3 p-0">
        <ProcessRow v-for="process in site.processes" :key="process.key" :site="site" :process="process" />
      </ul>
    </section>

    <SiteUses :site="site" />

    <div v-if="direct || passingText" class="grid gap-3">
      <p
        class="text-text-3 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs"
        data-testid="sites.overview.footer"
      >
        <button
          v-if="direct"
          type="button"
          class="focus-visible:ring-ring rounded-sm font-mono outline-none hover:underline focus-visible:ring-2"
          :title="t('sites.header.copyUrl', { url: direct })"
          data-testid="sites.header.directUrl"
          @click="copyUrl(direct)"
        >
          {{ direct }}
        </button>
        <span v-if="direct && passingText" aria-hidden="true">{{ t('sites.header.separator') }}</span>
        <button
          v-if="passingText"
          type="button"
          :class="LINK"
          :aria-expanded="showChecks"
          aria-controls="sites-checks"
          data-testid="sites.overview.checks"
          @click="showChecks = !showChecks"
        >
          {{ passingText }}
        </button>
      </p>
      <div v-if="showChecks" id="sites-checks">
        <SiteHealth :site="site" />
      </div>
    </div>
  </div>
</template>
