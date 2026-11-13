<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { ListChecks } from '@lucide/vue';
import { CommonCard, CommonIconTile, CommonProgressRing } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useDeployUiStore } from '../stores/ui';

// The Overview's Checks (UI design pass v2, board OrbEnv): the last checks this window ran as a ring, "N/M", and the
// first one that doesn't pass in red; before any, that they haven't run. Opening the page runs nothing: the card opens
// the Checks tab, where Run checks does.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const ui = useDeployUiStore();

const result = computed(() => ui.checkResults[props.target.environmentKey] ?? null);
const passing = computed(() => result.value?.checks.filter((check) => check.status === 'ok').length ?? 0);
const total = computed(() => result.value?.checks.length ?? 0);
const first = computed(
  () =>
    result.value?.checks.find((check) => check.status === 'fail') ??
    result.value?.checks.find((check) => check.status === 'warn') ??
    null,
);
</script>

<template>
  <CommonCard class="p-0" data-testid="deploy.overview.checks">
    <button
      type="button"
      class="hover:bg-accent-soft focus-visible:ring-ring flex w-full items-center gap-3 rounded-[inherit] px-4 py-3.5 text-left outline-none focus-visible:ring-2"
      data-testid="deploy.overview.checks.open"
      @click="ui.tab = 'checks'"
    >
      <CommonProgressRing
        v-if="result"
        :value="passing"
        :max="total"
        :size="44"
        :tone="first?.status === 'fail' ? 'danger' : first ? 'warning' : 'success'"
        :aria-label="t('deploy.overview.ring', { pass: passing, total })"
      />
      <CommonIconTile v-else :size="44" tone="neutral"><ListChecks aria-hidden="true" /></CommonIconTile>
      <span class="grid min-w-0 flex-1">
        <span class="text-text font-semibold">{{ t('deploy.tabs.checks') }}</span>
        <span
          v-if="first"
          class="truncate text-xs"
          :class="first.status === 'fail' ? 'text-danger' : 'text-warning'"
          data-testid="deploy.overview.checks.first"
          >{{
            t('deploy.overview.first', { check: t(`deploy.checks.id.${first.id}`), detail: first.detail })
          }}</span
        >
        <span v-else class="text-text-3 truncate text-xs">{{
          t(result ? 'deploy.overview.allPass' : 'deploy.overview.notRun')
        }}</span>
      </span>
    </button>
  </CommonCard>
</template>
