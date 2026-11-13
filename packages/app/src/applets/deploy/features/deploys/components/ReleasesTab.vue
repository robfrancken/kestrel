<script setup lang="ts">
import type { DeployRelease, DeployTarget } from '@suite/contracts';
import { Check, Clock, Layers, RefreshCw, RotateCcw, TriangleAlert } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonIconTile,
  CommonListCard,
  CommonListRow,
  CommonMoreFold,
  CommonSpinner,
  CommonStatTile,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { formatDateTime } from '#app/shared/dates';
import type { Releases } from '../composables/releases';
import { liveRelease } from '../composables/releases';
import { age, shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import { useDeployUiStore } from '../stores/ui';
import PersonAvatar from './PersonAvatar.vue';

// Releases (deploy applet design §4.1, §3.7; UI design pass v2, board OrbReleases): how many releases are kept and how
// long the live one has been live, as stat tiles; each kept release from every machine as a row (its tile, branch,
// commit, who and when) with Live or Roll back to this (its own run and approval); one amber strip saying rolling
// back doesn't undo migrations (UI clarity audit 36). The server's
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

const OUTCOME_TONE = { succeeded: 'success', failed: 'danger', cancelled: 'neutral' } as const;

const canRollBack = (release: DeployRelease): boolean => !release.current && release.activatedAt !== null;
const title = (release: DeployRelease): string =>
  [release.branch, shortSha(release.sha)].filter((part) => part).join(' ') || release.releaseId;
const meta = (release: DeployRelease): string =>
  [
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

const live = computed(() => liveRelease(props.releases.data.value));
const liveFor = computed(() => {
  const found = age(live.value?.activatedAt ?? null, Date.now());
  return found ? t(`deploy.age.${found.unit}`, { n: found.n }) : '—';
});
const count = computed(() => props.releases.data.value?.releases.items.length ?? 0);

async function rollBack(release: DeployRelease): Promise<void> {
  starting.value = release.releaseId;
  const deployId = await store.rollback(props.target.environmentKey, { releaseId: release.releaseId });
  starting.value = null;
  if (deployId) ui.openRun(deployId, props.target.environmentKey);
}
</script>

<template>
  <div class="grid gap-4" data-testid="deploy.releases">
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
      <div class="grid grid-cols-2 gap-3" data-testid="deploy.releases.stats">
        <CommonStatTile :value="kept ?? count" :label="t('deploy.releases.kept')" applet="deploy">
          <template #icon><Layers aria-hidden="true" /></template>
          <CommonChip v-if="target.server">{{
            t('deploy.releases.onServer', { server: target.server.name })
          }}</CommonChip>
        </CommonStatTile>
        <CommonStatTile :value="liveFor" :label="t('deploy.releases.liveFor')" tone="success">
          <template #icon><Clock aria-hidden="true" /></template>
        </CommonStatTile>
      </div>
      <CommonListCard :title="t('deploy.releases.title')" :count="count">
        <template #action>
          <span class="flex items-center gap-1">
            <CommonSpinner v-if="releases.loading.value" class="text-text-3 size-3.5" aria-hidden="true" />
            <CommonButton
              size="xs"
              variant="ghost"
              class="text-text-2"
              :disabled-reason="loadingOff"
              data-testid="deploy.releases.refresh"
              @click="releases.load()"
            >
              <RefreshCw class="size-3.5" aria-hidden="true" />
              {{ t('deploy.releases.refresh') }}
            </CommonButton>
          </span>
        </template>
        <p v-if="count === 0" class="text-text-3 px-3 text-sm" data-testid="deploy.releases.none">
          {{ t('deploy.releases.none') }}
        </p>
        <ul v-else :aria-label="t('deploy.releases.title')">
          <li
            v-for="release in releases.data.value.releases.items"
            :key="release.releaseId"
            :data-testid="`deploy.releases.row.${release.releaseId}`"
          >
            <CommonListRow :title="title(release)">
              <template #lead>
                <CommonIconTile :size="32" :tone="release.current ? 'success' : 'neutral'">
                  <Check v-if="release.current" aria-hidden="true" />
                  <Layers v-else aria-hidden="true" />
                </CommonIconTile>
              </template>
              <template #meta>
                <CommonChip v-if="release.sha" mono>{{ shortSha(release.sha) }}</CommonChip>
                <PersonAvatar v-if="release.by" :name="release.by" />
                <span class="text-text-3 text-xs">{{ meta(release) }}</span>
              </template>
              <template #trailing>
                <CommonBadge v-if="release.current" tone="success" data-testid="deploy.releases.current">{{
                  t('deploy.releases.current')
                }}</CommonBadge>
                <CommonButton
                  v-else-if="canRollBack(release)"
                  size="sm"
                  variant="outline"
                  :disabled-reason="startingOff"
                  :data-testid="`deploy.releases.rollback.${release.releaseId}`"
                  @click="rollBack(release)"
                >
                  <RotateCcw class="size-3.5" aria-hidden="true" />
                  {{ t('deploy.releases.rollback') }}
                </CommonButton>
              </template>
            </CommonListRow>
          </li>
        </ul>
        <p v-if="releases.data.value.releases.truncated" class="text-text-3 px-3 text-xs">
          {{ t('deploy.releases.truncated') }}
        </p>
      </CommonListCard>
      <p
        class="bg-warning-soft text-warning inline-flex items-center gap-2 justify-self-start rounded-[10px] px-3 py-2 text-xs font-medium"
        data-testid="deploy.releases.rollbackHint"
      >
        <TriangleAlert class="size-3.5 shrink-0" aria-hidden="true" />
        {{ intro }}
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
              <CommonBadge :tone="OUTCOME_TONE[entry.outcome]">{{
                t(`deploy.state.${entry.outcome}`)
              }}</CommonBadge>
              <span>{{ t(`deploy.kind.${entry.kind}`) }}</span>
              <CommonChip mono>{{ shortSha(entry.sha) }}</CommonChip>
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
