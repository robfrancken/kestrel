<script setup lang="ts">
import type { DeployRelease, DeployTarget } from '@suite/contracts';
import { RefreshCw } from '@lucide/vue';
import { CommonButton, CommonMoreFold, CommonSpinner } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import type { Releases } from '../composables/releases';
import { shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';

// Releases (deploy applet design §4.1, §3.7; UI design pass, board OrbReleases): one line on what the Server keeps and
// that rolling back doesn't undo migrations (UI clarity audit 36), then each kept release from every machine as a row:
// its branch and commit, who and when, and either Live or Roll back to this (its own run and approval). The server's
// history folds under "More". A release's branch, commit and author are the Server's own text: text nodes.
const props = defineProps<{ target: DeployTarget; releases: Releases }>();
const { t } = useI18n();
const store = useTargetsStore();
const ui = useDeployUiStore();
const starting = shallowRef<string | null>(null);
const environment = computed(
  () => store.environment(props.target.environmentKey)?.name ?? props.target.environmentKey,
);
const kept = computed(() => store.recipe?.section?.recipe.keepReleases ?? null);
const intro = computed(() =>
  kept.value !== null && props.target.server !== null && props.target.servers.length <= 1
    ? t('deploy.releases.intro', { n: kept.value, server: props.target.server.name })
    : t('deploy.releases.rollbackHint', { environment: environment.value }),
);

const OUTCOME_TONE = { succeeded: 'text-text-2', failed: 'text-danger', cancelled: 'text-text-3' } as const;

const canRollBack = (release: DeployRelease): boolean => !release.current && release.activatedAt !== null;
const title = (release: DeployRelease): string =>
  [release.branch, shortSha(release.sha)].filter((part) => part).join(' ') || release.releaseId;
const meta = (release: DeployRelease): string =>
  [
    release.by ?? t('deploy.releases.unknown'),
    release.activatedAt ? formatDateTime(release.activatedAt) : t('deploy.releases.notLive'),
    release.migrationsRan > 0
      ? t('deploy.releases.migrations', { n: release.migrationsRan }, release.migrationsRan)
      : null,
  ]
    .filter((part) => part)
    .join(' · ');
/** Why Refresh is off: a read. */
const loadingOff = computed(() => (props.releases.loading.value ? t('deploy.off.releases.loading') : null));
/** Why Roll back to this is off: another rollback being prepared. */
const startingOff = computed(() =>
  starting.value !== null ? t('deploy.off.releases.starting', { release: starting.value }) : null,
);
/** The first of the two, said once under the intro. */
const off = computed(() => loadingOff.value ?? startingOff.value);

async function rollBack(release: DeployRelease): Promise<void> {
  starting.value = release.releaseId;
  const deployId = await store.rollback(props.target.environmentKey, { releaseId: release.releaseId });
  starting.value = null;
  if (deployId) ui.openRun(deployId, props.target.environmentKey);
}
</script>

<template>
  <div class="grid gap-5" data-testid="deploy.releases">
    <div class="flex items-start gap-3">
      <p class="text-text-2 flex-1" data-testid="deploy.releases.rollbackHint">{{ intro }}</p>
      <CommonSpinner v-if="releases.loading.value" class="text-text-3 mt-1 size-3.5" aria-hidden="true" />
      <CommonButton
        size="sm"
        variant="ghost"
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
      <p
        v-if="releases.data.value.releases.items.length === 0"
        class="text-text-3 text-sm"
        data-testid="deploy.releases.none"
      >
        {{ t('deploy.releases.none') }}
      </p>
      <ul v-else class="divide-line-faint grid divide-y" :aria-label="t('deploy.releases.title')">
        <li
          v-for="release in releases.data.value.releases.items"
          :key="release.releaseId"
          class="flex min-h-14 items-center gap-3 py-2"
          :data-testid="`deploy.releases.row.${release.releaseId}`"
        >
          <span
            class="size-[7px] shrink-0 rounded-full"
            :class="release.current ? 'bg-success' : 'bg-text-3'"
            aria-hidden="true"
          />
          <span class="grid min-w-0 flex-1">
            <span class="text-text truncate font-medium" :title="release.releaseId">{{
              title(release)
            }}</span>
            <span class="text-text-3 truncate text-xs">{{ meta(release) }}</span>
          </span>
          <span v-if="release.current" class="text-success text-xs" data-testid="deploy.releases.current">{{
            t('deploy.releases.current')
          }}</span>
          <CommonButton
            v-else-if="canRollBack(release)"
            size="sm"
            variant="secondary"
            :disabled-reason="startingOff"
            :data-testid="`deploy.releases.rollback.${release.releaseId}`"
            @click="rollBack(release)"
          >
            {{ t('deploy.releases.rollback') }}
          </CommonButton>
        </li>
      </ul>
      <p v-if="releases.data.value.releases.truncated" class="text-text-3 text-xs">
        {{ t('deploy.releases.truncated') }}
      </p>
      <CommonMoreFold :label="t('deploy.releases.history')" data-testid="deploy.releases.historyFold">
        <section class="grid gap-1" data-testid="deploy.releases.history">
          <p v-if="releases.data.value.history.items.length === 0" class="text-text-3 text-sm">
            {{ t('deploy.releases.noHistory') }}
          </p>
          <ul v-else class="grid gap-0.5">
            <li
              v-for="entry in releases.data.value.history.items"
              :key="`${entry.deployId}-${entry.finishedAt}`"
              class="text-text-2 flex flex-wrap items-center gap-x-2 py-1 text-xs"
              :data-testid="`deploy.releases.history.${entry.deployId}`"
            >
              <span :class="OUTCOME_TONE[entry.outcome]">{{ t(`deploy.state.${entry.outcome}`) }}</span>
              <span>{{ t(`deploy.kind.${entry.kind}`) }}</span>
              <span class="font-mono">{{ shortSha(entry.sha) }}</span>
              <span class="text-text-3">{{
                t('deploy.releases.historyMeta', { by: entry.by, at: formatDateTime(entry.finishedAt) })
              }}</span>
            </li>
          </ul>
        </section>
      </CommonMoreFold>
    </template>
  </div>
</template>
