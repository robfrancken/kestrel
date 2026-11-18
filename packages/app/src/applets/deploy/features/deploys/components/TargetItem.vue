<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CircleMinus } from '@lucide/vue';
import { CommonBadge } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoud } from '#app/shell/cue';
import { targetState, type Tone } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// One environment in the list of environments (deploy applet design §4.1; UI design pass v2, board OrbEnv, principle 8):
// its icon in its colour, its plain name, and on the right a Failed badge when the last deploy failed, else a small
// dot in its state's colour. The state in words is the dot's tooltip and its text for screen readers. Where it deploys
// to is on its page.
const props = defineProps<{ target: DeployTarget; active: boolean }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();

const DOTS: Record<Tone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  neutral: 'bg-text-3',
  danger: 'bg-danger',
};
const environment = computed(() => store.environment(props.target.environmentKey));
const colour = computed(() => {
  const tag = environment.value?.tag;
  return tag && isLoud(tag) ? `var(--env-${tag})` : 'var(--color-text-3)';
});
const state = computed(() => targetState(props.target, t, Date.now()));
</script>

<template>
  <li class="relative">
    <button
      type="button"
      class="focus-visible:ring-ring flex h-[34px] w-full items-center gap-[9px] rounded-[9px] px-2.5 text-left text-sm outline-none focus-visible:ring-2"
      :class="
        active
          ? 'bg-surface-1 text-text font-medium shadow-[0_0_0_1px_var(--color-line),0_1px_2px_var(--color-line)]'
          : 'text-text-2 hover:bg-surface-3 hover:text-text'
      "
      :aria-current="active ? 'true' : undefined"
      :data-testid="`deploy.sidebar.target.${target.environmentKey}`"
      @click="ui.select(target.environmentKey)"
    >
      <CircleMinus class="size-[15px] shrink-0" :style="{ color: colour }" aria-hidden="true" />
      <!-- The Project's own name for the environment: data. -->
      <span
        class="min-w-0 flex-1 truncate"
        translate="no"
        :title="environment?.name ?? target.environmentKey"
        >{{ environment?.name ?? target.environmentKey }}</span
      >
      <CommonBadge
        v-if="state.tone === 'danger'"
        tone="danger"
        :dot="false"
        :title="state.text"
        :data-testid="`deploy.sidebar.target.${target.environmentKey}.state`"
        >{{ t('deploy.sidebar.failed') }}</CommonBadge
      >
      <template v-else>
        <span
          class="size-[7px] shrink-0 rounded-full"
          :class="DOTS[state.tone]"
          :title="state.text"
          aria-hidden="true"
        />
        <span class="sr-only" :data-testid="`deploy.sidebar.target.${target.environmentKey}.state`">{{
          state.text
        }}</span>
      </template>
    </button>
  </li>
</template>
