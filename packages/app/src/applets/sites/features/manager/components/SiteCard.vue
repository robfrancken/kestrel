<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { CircleAlert, Play } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonCard, CommonChip, CommonSparkline } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { homeAge, useNow } from '#app/shell/components/home/age';
import { openInBrowser } from '../composables/commands';
import { today } from '../composables/request-stats';
import { processNameKey, stateTone } from '../composables/view';
import { useImageRunStore } from '../stores/image-run';
import { useSitesStore } from '../stores/sites';
import type { SiteToday } from '../stores/sites-today';
import { useManagerUiStore } from '../stores/ui';

// One site in the list of sites (board OutSites v2): its name and address, and its state as a badge,
// which open the site; its runtime and kind as chips; its requests today with a trend; and one footer line: the crashed
// process with See why (its log), or when it last ran with Start, or Open while it serves. The state shows once, in
// the badge (hunt 7).
const props = defineProps<{ site: Site; requests: SiteToday | null }>();
const { t } = useI18n();
const store = useSitesStore();
const imageRun = useImageRunStore();
const ui = useManagerUiStore();
const now = useNow();

const id = computed(() => `sites.list.site.${props.site.id}`);
const state = computed(() => props.site.runtime.state);
const host = computed(() => {
  try {
    return props.site.url ? new URL(props.site.url).host : null;
  } catch {
    return null;
  }
});
const php = computed(() =>
  props.site.kind === 'laravel' || props.site.kind === 'php' ? props.site.php.runtime : null,
);
const counted = computed(() => (props.requests ? today(props.requests.items, now.value) : null));
const crashed = computed(
  () =>
    Object.entries(props.site.runtime.processes).find(([, process]) => process.state === 'crashed')?.[0] ??
    null,
);
const crashedName = computed(() => {
  const key = crashed.value === null ? null : processNameKey(crashed.value);
  return key === null ? crashed.value : t(key);
});
/** When the site last changed state: its processes' newest change. */
const since = computed(() =>
  Object.values(props.site.runtime.processes)
    .map((process) => process.since)
    .filter((at): at is string => at !== null)
    .sort()
    .at(-1),
);
const canOpen = computed(
  () => props.site.url !== null && (state.value === 'running' || state.value === 'partial'),
);
const stoppedAge = computed(() =>
  since.value
    ? homeAge(since.value, now.value, 'long', {
        now: t('shell.home.age.inSentence.now'),
        yesterday: t('shell.home.age.inSentence.yesterday'),
      })
    : null,
);
</script>

<template>
  <li class="flex min-w-0" :data-testid="id">
    <CommonCard class="min-w-0 flex-1 gap-3 p-4">
      <div class="flex min-w-0 items-center gap-3">
        <button
          type="button"
          class="focus-visible:ring-ring/50 flex min-w-0 flex-1 items-center gap-3 rounded-[10px] text-left outline-none focus-visible:ring-3"
          :data-testid="`${id}.open`"
          @click="ui.select(site.id)"
        >
          <span class="min-w-0 flex-1">
            <span class="text-text block truncate font-semibold">{{ site.name }}</span>
            <span v-if="host" class="text-text-3 block truncate font-mono text-xs">{{ host }}</span>
          </span>
        </button>
        <CommonBadge :tone="stateTone(state)" :data-testid="`${id}.state`">{{
          t(`sites.state.${state}`)
        }}</CommonBadge>
      </div>
      <div class="flex flex-wrap gap-1.5">
        <CommonChip v-if="php">{{ t('sites.list.php', { version: php.version }) }}</CommonChip>
        <CommonChip>{{ t(`sites.kind.${site.kind}`) }}</CommonChip>
      </div>
      <div v-if="counted" class="flex items-end justify-between gap-3" :data-testid="`${id}.today`">
        <span>
          <span
            class="text-text block text-[calc(var(--suite-ui-font-size)*20/14)] leading-none font-semibold"
            >{{ requests?.more ? `${counted.count}+` : counted.count }}</span
          >
          <span class="text-text-3 mt-1 block text-xs">{{ t('sites.list.today', counted.count) }}</span>
        </span>
        <CommonSparkline :values="counted.trend" :width="96" :height="24" />
      </div>
      <!-- A site that is starting or stopping has nothing for the footer: no empty, ruled line under it. -->
      <div
        v-if="crashed !== null || state === 'stopped' || canOpen"
        class="border-line-faint flex min-h-8 items-center gap-2 border-t pt-3 text-xs"
        :data-testid="`${id}.footer`"
      >
        <template v-if="crashed !== null">
          <CircleAlert class="text-danger size-4 shrink-0" aria-hidden="true" />
          <span class="text-danger min-w-0 flex-1 truncate font-medium">{{
            t('sites.list.crashed', { process: crashedName })
          }}</span>
          <CommonButton
            variant="outline"
            size="sm"
            :data-testid="`${id}.action`"
            @click="ui.showLog(site.id, crashed)"
            >{{ t('sites.list.seeWhy') }}</CommonButton
          >
        </template>
        <template v-else-if="state === 'stopped'">
          <span class="text-text-3 min-w-0 flex-1 truncate" :data-testid="`${id}.lastRan`">{{
            stoppedAge ? t('sites.list.lastRan', { age: stoppedAge }) : ''
          }}</span>
          <CommonButton
            variant="outline"
            size="sm"
            :disabled-reason="site.missing ? t('sites.header.missing', { path: site.rootPath }) : undefined"
            :data-testid="`${id}.action`"
            @click="site.image ? imageRun.runAgain(site) : store.start(site.id)"
          >
            <Play aria-hidden="true" />{{ site.image ? t('sites.header.runImage') : t('sites.header.start') }}
          </CommonButton>
        </template>
        <template v-else>
          <span class="min-w-0 flex-1" />
          <CommonButton
            variant="outline"
            size="sm"
            :data-testid="`${id}.action`"
            @click="openInBrowser(site)"
            >{{ t('sites.header.open') }}</CommonButton
          >
        </template>
      </div>
    </CommonCard>
  </li>
</template>
