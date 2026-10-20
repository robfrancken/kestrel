<script setup lang="ts">
import { useI18n } from 'vue-i18n';

import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import TargetItem from './TargetItem.vue';

// The sidebar (deploy applet design §4.1): "This project", one row per environment with its linked Server and path and
// its last run. Phase 2 adds every saved Server below.
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();
</script>

<template>
  <aside
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('deploy.sidebar.label')"
    data-testid="deploy.sidebar"
  >
    <div class="flex h-[40px] shrink-0 items-center pr-1.5 pl-3">
      <h2 class="text-text-3 truncate text-xs font-medium" data-testid="deploy.sidebar.project">
        {{ store.project?.name ?? t('deploy.sidebar.label') }}
      </h2>
    </div>
    <section class="min-h-0 flex-1 overflow-auto px-1.5 pb-2" data-testid="deploy.sidebar.section.project">
      <h3 class="text-text-3 px-3 pt-1 pb-1 text-xs font-medium">{{ t('deploy.sidebar.thisProject') }}</h3>
      <ul>
        <TargetItem
          v-for="target in store.targets"
          :key="target.environmentKey"
          :target="target"
          :active="ui.runId === null && target.environmentKey === ui.shownKey"
        />
      </ul>
    </section>
  </aside>
</template>
