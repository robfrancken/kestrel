<script setup lang="ts">
import type { DeployRelease, DeployTarget } from '@suite/contracts';
import { RefreshCw, RotateCcw } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import type { Releases } from '../composables/releases';
import { shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// Releases (deploy applet design §4.1, §3.7): what the Server keeps, from every machine, with a Current badge and
// Prepare rollback to this release per kept release (its own run and approval); the server's history below. Rolling
// back the code never undoes a release's migrations, which the rollback's plan says, as does the line under the heading
// (UI clarity audit 36).
const props = defineProps<{ target: DeployTarget; releases: Releases }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();
const starting = shallowRef<string | null>(null);
const environment = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);

const OUTCOME_TONE = { succeeded: 'success', failed: 'danger', cancelled: 'neutral' } as const;

const canRollBack = (release: DeployRelease): boolean => !release.current && release.activatedAt !== null;
/** Why Refresh is off: a read. */
const loadingOff = computed(() => (props.releases.loading.value ? t('deploy.off.releases.loading') : null));
/** Why Prepare rollback is off: another rollback being prepared. */
const startingOff = computed(() =>
  starting.value !== null ? t('deploy.off.releases.starting', { release: starting.value }) : null,
);
/** The first of the two, said once under the list's header. */
const off = computed(() => loadingOff.value ?? startingOff.value);

async function rollBack(release: DeployRelease): Promise<void> {
  starting.value = release.releaseId;
  const deployId = await store.rollback(props.target.environmentKey, { releaseId: release.releaseId });
  starting.value = null;
  if (deployId) ui.openRun(deployId, props.target.environmentKey);
}
</script>

<template>
  <div class="grid gap-4 px-4 py-3" data-testid="deploy.releases">
    <div class="flex items-center gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('deploy.releases.title') }}</h3>
      <CommonSpinner v-if="releases.loading.value" class="text-text-3 size-3.5" aria-hidden="true" />
      <CommonButton
        size="sm"
        variant="ghost"
        class="ml-auto"
        :disabled-reason="loadingOff"
        data-testid="deploy.releases.refresh"
        @click="releases.load()"
      >
        <RefreshCw class="size-3.5" aria-hidden="true" />
        {{ t('deploy.releases.refresh') }}
      </CommonButton>
    </div>
    <p v-if="off" class="text-text-3 text-xs" data-testid="deploy.releases.disabledReason">{{ off }}</p>
    <p
      v-if="releases.failure.value"
      class="text-text-2 text-sm"
      role="status"
      data-testid="deploy.releases.failure"
    >
      {{ releases.failure.value }}
    </p>
    <template v-else-if="releases.data.value">
      <p class="text-text-3 text-xs" data-testid="deploy.releases.rollbackHint">
        {{ t('deploy.releases.rollbackHint', { environment }) }}
      </p>
      <p
        v-if="releases.data.value.releases.items.length === 0"
        class="text-text-3 text-sm"
        data-testid="deploy.releases.none"
      >
        {{ t('deploy.releases.none') }}
      </p>
      <ul v-else class="grid gap-0.5" :aria-label="t('deploy.releases.title')">
        <li
          v-for="release in releases.data.value.releases.items"
          :key="release.releaseId"
          class="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 rounded-[var(--suite-radius-control)] px-3 py-1.5 text-xs"
          :data-testid="`deploy.releases.row.${release.releaseId}`"
        >
          <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span class="text-text font-mono">{{ release.releaseId }}</span>
            <CommonBadge v-if="release.current" variant="secondary" data-testid="deploy.releases.current">{{
              t('deploy.releases.current')
            }}</CommonBadge>
            <span class="text-text-3">{{
              t('deploy.releases.meta', {
                ref: release.branch ?? '',
                sha: shortSha(release.sha),
                by: release.by ?? t('deploy.releases.unknown'),
                at: release.activatedAt ? formatDateTime(release.activatedAt) : t('deploy.releases.notLive'),
              })
            }}</span>
            <span v-if="release.migrationsRan > 0" class="text-text-3">{{
              t('deploy.releases.migrations', { n: release.migrationsRan }, release.migrationsRan)
            }}</span>
          </span>
          <CommonButton
            v-if="canRollBack(release)"
            size="sm"
            variant="outline"
            :disabled-reason="startingOff"
            :data-testid="`deploy.releases.rollback.${release.releaseId}`"
            @click="rollBack(release)"
          >
            <RotateCcw class="size-3.5" aria-hidden="true" />
            {{ t('deploy.releases.rollback') }}
          </CommonButton>
        </li>
      </ul>
      <p v-if="releases.data.value.releases.truncated" class="text-text-3 text-xs">
        {{ t('deploy.releases.truncated') }}
      </p>
      <section class="grid gap-1" data-testid="deploy.releases.history">
        <h3 class="text-text-2 text-xs font-medium">{{ t('deploy.releases.history') }}</h3>
        <p v-if="releases.data.value.history.items.length === 0" class="text-text-3 text-sm">
          {{ t('deploy.releases.noHistory') }}
        </p>
        <ul v-else class="grid gap-0.5">
          <li
            v-for="entry in releases.data.value.history.items"
            :key="`${entry.deployId}-${entry.finishedAt}`"
            class="text-text-2 flex flex-wrap items-center gap-x-2 px-3 py-1 text-xs"
            :data-testid="`deploy.releases.history.${entry.deployId}`"
          >
            <StatusPill :tone="OUTCOME_TONE[entry.outcome]" :label="t(`deploy.state.${entry.outcome}`)" />
            <span>{{ t(`deploy.kind.${entry.kind}`) }}</span>
            <span class="font-mono">{{ shortSha(entry.sha) }}</span>
            <span class="text-text-3">{{
              t('deploy.releases.historyMeta', { by: entry.by, at: formatDateTime(entry.finishedAt) })
            }}</span>
          </li>
        </ul>
      </section>
    </template>
  </div>
</template>
