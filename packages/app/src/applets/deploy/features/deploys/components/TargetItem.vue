<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';
import { targetState, type Tone } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// One environment in the list of environments (deploy applet design §4.1; UI design pass, board OrbEnv, principle 8):
// a small dot (in its colour on staging and production, grey elsewhere), its plain name, and its state in words on the
// right, red when the last deploy failed. Where it deploys to is on its page.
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
  return tag && isLoud(tag) ? `var(--env-${tag})` : 'var(--color-text-3)';
});
const state = computed(() => targetState(props.target, t, Date.now()));
</script>

<template>
  <li class="relative">
    <button
      type="button"
      class="focus-visible:ring-ring flex min-h-9 w-full items-center gap-2 rounded-[var(--suite-radius-control)] px-2 py-1.5 text-left text-sm outline-none focus-visible:ring-2"
      :class="active ? 'bg-surface-3 text-text font-medium' : 'text-text hover:bg-surface-3'"
      :aria-current="active ? 'true' : undefined"
      :data-testid="`deploy.sidebar.target.${target.environmentKey}`"
      @click="ui.select(target.environmentKey)"
    >
      <span class="size-[7px] shrink-0 rounded-full" :style="{ background: dot }" aria-hidden="true" />
      <!-- The Project's own name for the environment: data. -->
      <span class="min-w-0 flex-1 truncate" translate="no">{{
        environment?.name ?? target.environmentKey
      }}</span>
      <span
        class="shrink-0 text-xs font-normal"
        :class="TONES[state.tone]"
        :data-testid="`deploy.sidebar.target.${target.environmentKey}.state`"
        >{{ state.text }}</span
      >
    </button>
  </li>
</template>
