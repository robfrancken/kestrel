<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { runTone, type Tone } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// One environment in the sidebar (deploy applet design §4.1): its pill, the linked Server and path in text-3, and the
// last run's status dot, which always has its state in words for assistive technology.
const props = defineProps<{ target: DeployTarget; active: boolean }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();

const DOT: Record<Tone, string> = {
  success: 'text-success',
  warning: 'text-warning',
  neutral: 'text-neutral',
  danger: 'text-danger',
};
const environment = computed(() => store.environment(props.target.environmentKey));
const where = computed(() => {
  const server = props.target.server?.name ?? null;
  const path = props.target.settings?.path ?? null;
  if (server === null) return t('deploy.sidebar.noServer');
  return path === null ? server : t('deploy.sidebar.where', { server, path });
});
const last = computed(() => props.target.lastRun);
</script>

<template>
  <li class="relative">
    <span
      v-if="active"
      class="bg-selection-bar absolute inset-y-1 left-0 w-[2px] rounded-[2px]"
      aria-hidden="true"
    />
    <button
      type="button"
      class="focus-visible:ring-ring grid w-full gap-0.5 rounded-[var(--suite-radius-control)] py-1.5 pr-2 pl-3 text-left text-xs outline-none focus-visible:ring-2"
      :class="active ? 'bg-accent-soft text-text' : 'text-text-2 hover:bg-surface-3 hover:text-text'"
      :aria-current="active ? 'true' : undefined"
      :data-testid="`deploy.sidebar.target.${target.environmentKey}`"
      @click="ui.select(target.environmentKey)"
    >
      <span class="flex min-w-0 items-center gap-2">
        <EnvironmentBadge
          v-if="environment"
          :environment="environment.tag"
          :label="environment.name"
          class="min-w-0"
        />
        <span v-else class="truncate font-medium">{{ target.environmentKey }}</span>
        <span
          v-if="last"
          class="ml-auto size-[5px] shrink-0 rounded-full bg-current"
          :class="DOT[runTone(last.state)]"
          aria-hidden="true"
        />
        <span v-if="last" class="sr-only">{{ t(`deploy.state.${last.state}`) }}</span>
      </span>
      <span
        class="truncate font-mono text-[11px]"
        :class="active ? 'text-text-2' : 'text-text-3'"
        :title="where"
        >{{ where }}</span
      >
    </button>
  </li>
</template>
