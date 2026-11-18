<script setup lang="ts">
import type { Site } from '@suite/contracts';
import { GitBranch, Globe, Play, Radio, Square } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { toggleSite } from '../composables/commands';
import { shareActive } from '../composables/shares';
import { isActive, stateTone, type Tone } from '../composables/view';
import { useSitesStore } from '../stores/sites';
import { useManagerUiStore } from '../stores/ui';

// One site in the sidebar (local sites design §11.1; board OutSite v2): a globe, or a branch for a branch site, its
// name and its state dot, and Start or Stop on hover; the one shown is raised in white. A branch site sits indented
// under its main site. The dot always has its state in words for assistive technology. A shared
// site (Phase 3 plan §3.4) has a badge, in words too.
const props = defineProps<{ site: Site; active: boolean }>();
const { t } = useI18n();
const store = useSitesStore();
const ui = useManagerUiStore();

const DOT: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  neutral: 'bg-text-3',
  danger: 'bg-danger',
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
    <button
      type="button"
      class="focus-visible:ring-ring flex h-[34px] min-w-0 flex-1 items-center gap-[9px] rounded-[9px] px-2.5 text-left outline-none focus-visible:ring-2"
      :class="
        active
          ? 'bg-background text-text dark:bg-surface-3 font-medium shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)]'
          : 'text-text-2 hover:bg-accent-soft hover:text-text'
      "
      :aria-current="active ? 'true' : undefined"
      :title="
        site.branch && mainName
          ? t('sites.sidebar.branch', { branch: site.branch.name, name: mainName })
          : site.name
      "
      :data-testid="`sites.sidebar.site.${site.id}`"
      @click="ui.select(site.id)"
    >
      <GitBranch v-if="site.branch" class="text-text-3 size-4 shrink-0" aria-hidden="true" />
      <Globe v-else class="text-text-3 size-4 shrink-0" aria-hidden="true" />
      <span class="min-w-0 flex-1 truncate">{{ site.name }}</span>
      <span v-if="shared" class="text-warning shrink-0" :data-testid="`sites.sidebar.shared.${site.id}`">
        <Radio class="size-3" aria-hidden="true" />
        <span class="sr-only">{{ t('sites.sidebar.shared') }}</span>
      </span>
      <!-- The start/stop button shows over the row's end on hover or focus, in place of the dot. -->
      <span
        class="size-[7px] shrink-0 rounded-full group-hover:opacity-0 group-has-[[data-row-toggle]:focus-visible]:opacity-0"
        :class="DOT[stateTone(state)]"
        aria-hidden="true"
      />
      <span class="sr-only">{{ t(`sites.state.${state}`) }}</span>
    </button>
    <CommonButton
      size="icon-xs"
      variant="ghost"
      class="text-text-3 absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover:opacity-100 focus-visible:opacity-100"
      data-row-toggle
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
