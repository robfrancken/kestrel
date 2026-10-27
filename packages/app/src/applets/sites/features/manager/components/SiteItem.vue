<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { Play, Radio, Square } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { toggleSite } from '../composables/commands';
import { shareActive } from '../composables/shares';
import { isActive, stateTone, type Tone } from '../composables/view';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';

// One site in the sidebar (local sites design §11.1): its state dot, its name, and Start or Stop on hover. A branch
// site sits indented under its main site. The dot always has its state in words for assistive technology. A shared
// site (Phase 3 plan §3.4) has a badge, in words too.
const props = defineProps<{ site: Site; active: boolean }>();
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();

const DOT: Record<Tone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  neutral: 'text-neutral',
  danger: 'text-danger',
};
const state = computed(() => props.site.runtime.state);
const running = computed(() => isActive(state.value));
const shared = computed(() => shareActive(props.site.share));
const mainName = computed(() =>
  props.site.branch === null ? null : (store.byId(props.site.branch.mainSiteId)?.name ?? null),
);
</script>

<template>
  <li class="group relative flex items-center" :class="site.branch ? 'pl-3' : ''">
    <span
      v-if="active"
      class="bg-selection-bar absolute inset-y-1 left-0 w-[2px] rounded-[2px]"
      aria-hidden="true"
    />
    <button
      type="button"
      class="focus-visible:ring-ring flex h-7 min-w-0 flex-1 items-center gap-2 rounded-[var(--suite-radius-control)] pr-1 pl-3 text-left text-xs outline-none focus-visible:ring-2"
      :class="
        active ? 'bg-accent-soft text-text font-medium' : 'text-text-2 hover:bg-surface-3 hover:text-text'
      "
      :aria-current="active ? 'true' : undefined"
      :title="mainName ? t('sites.sidebar.branch', { name: mainName }) : undefined"
      :data-testid="`sites.sidebar.site.${site.id}`"
      @click="ui.select(site.id)"
    >
      <span
        class="size-[5px] shrink-0 rounded-full bg-current"
        :class="DOT[stateTone(state)]"
        aria-hidden="true"
      />
      <span class="min-w-0 flex-1 truncate">{{ site.name }}</span>
      <span v-if="shared" class="text-warning shrink-0" :data-testid="`sites.sidebar.shared.${site.id}`">
        <Radio class="size-3" aria-hidden="true" />
        <span class="sr-only">{{ t('sites.sidebar.shared') }}</span>
      </span>
      <span class="sr-only">{{ t(`sites.state.${state}`) }}</span>
    </button>
    <CommonButton
      size="icon-xs"
      variant="ghost"
      class="text-text-3 mr-1 shrink-0 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      :aria-label="t(running ? 'sites.sidebar.stop' : 'sites.sidebar.start', { name: site.name })"
      :title="t(running ? 'sites.sidebar.stop' : 'sites.sidebar.start', { name: site.name })"
      :data-testid="`sites.sidebar.toggle.${site.id}`"
      @click="toggleSite(site)"
    >
      <Square v-if="running" class="size-3" aria-hidden="true" />
      <Play v-else class="size-3" aria-hidden="true" />
    </CommonButton>
  </li>
</template>
