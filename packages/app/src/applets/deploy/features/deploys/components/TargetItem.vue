<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { runTone, type Tone } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// One environment in the list of environments (deploy applet design §4.1; UI design pass, board OrbEnv): its pill, the
// last run's state in words and its colour, and the linked Server and path.
const props = defineProps<{ target: DeployTarget; active: boolean }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();

const TONES: Record<Tone, string> = {
  success: 'text-text-3',
  warning: 'text-warning',
  neutral: 'text-text-3',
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
    <button
      type="button"
      class="focus-visible:ring-ring grid min-h-11 w-full gap-0.5 rounded-[var(--suite-radius-control)] px-2 py-1.5 text-left text-xs outline-none focus-visible:ring-2"
      :class="active ? 'bg-surface-3 text-text' : 'text-text-2 hover:bg-surface-3 hover:text-text'"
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
        <span v-if="last" class="ml-auto shrink-0 text-[11px]" :class="TONES[runTone(last.state)]">{{
          t(`deploy.state.${last.state}`)
        }}</span>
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
