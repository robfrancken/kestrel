<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';
import { runTone, targetWhere, type Tone } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// One environment in the list of environments (deploy applet design §4.1; UI design pass, board OrbEnv, principle 8):
// its plain name, after a small dot in its colour on staging and production as the Project switcher shows it, the last
// run's state in words and its colour, and the linked Server and path.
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
const dot = computed(() => {
  const tag = environment.value?.tag;
  return tag && isLoud(tag) ? `var(--env-${tag})` : null;
});
const where = computed(() => targetWhere(props.target, t));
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
        <span class="flex min-w-0 items-center gap-1.5 text-sm" :class="active ? 'font-medium' : ''">
          <span
            v-if="dot"
            class="size-[7px] shrink-0 rounded-full"
            :style="{ background: dot }"
            aria-hidden="true"
          />
          <!-- The Project's own name for the environment: data. -->
          <span class="truncate" translate="no">{{ environment?.name ?? target.environmentKey }}</span>
        </span>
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
