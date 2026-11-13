<script setup lang="ts">
import { Check, Minus } from '@lucide/vue';
import { CommonCard, CommonChip, CommonIconTile } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { liveRelease, type ServerReleases } from '../composables/releases';
import { age, shortSha } from '../composables/view';
import PersonAvatar from './PersonAvatar.vue';

// What is live (UI design pass v2, board OrbEnv): a check tile, "Live now", the live release's commit subject (or its
// branch), its SHA as a chip, who deployed it and how long ago. The release's branch, SHA and author are the Server's
// own text: text nodes. Before the releases are read it shows nothing; with none live, it says so.
const props = defineProps<{ releases: ServerReleases | null; subject: string | null }>();
const { t } = useI18n();

const live = computed(() => liveRelease(props.releases));
const title = computed(() => {
  const release = live.value;
  if (!release) return t('deploy.toolbar.nothingLive');
  return props.subject ?? (release.branch || release.releaseId);
});
const when = computed(() => {
  const found = age(live.value?.activatedAt ?? null, Date.now());
  return found ? t(`deploy.age.${found.unit}`, { n: found.n }) : '';
});
</script>

<template>
  <CommonCard
    v-if="releases"
    class="flex-row items-center gap-3 px-4 py-3.5"
    data-testid="deploy.toolbar.live"
  >
    <CommonIconTile :size="36" :tone="live ? 'success' : 'neutral'">
      <Check v-if="live" aria-hidden="true" />
      <Minus v-else aria-hidden="true" />
    </CommonIconTile>
    <span class="grid min-w-0 flex-1">
      <span class="text-text-3 text-xs">{{ t('deploy.live.label') }}</span>
      <span class="text-text truncate font-semibold" :title="live?.releaseId">{{ title }}</span>
    </span>
    <template v-if="live">
      <CommonChip v-if="live.sha" mono>{{ shortSha(live.sha) }}</CommonChip>
      <CommonChip v-if="live.branch" mono>{{ live.branch }}</CommonChip>
      <PersonAvatar v-if="live.by" :name="live.by" />
      <span v-if="when" class="text-text-3 text-xs tabular-nums">{{ when }}</span>
    </template>
  </CommonCard>
</template>
