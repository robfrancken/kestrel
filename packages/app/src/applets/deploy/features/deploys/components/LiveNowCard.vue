<script setup lang="ts">
import { CommonCard, CommonMetaLine } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { liveRelease, type ServerReleases } from '../composables/releases';
import { age, shortSha } from '../composables/view';

// What is live (UI design pass v2, board OrbEnv): "Live now", the live release's commit subject (or its branch), then
// one quiet line: its SHA, its branch when the title isn't already the branch, who deployed it by name and how long ago. No
// tile or chips (calm-UI pass 11). The release's branch, SHA and author are the Server's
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
    <span class="grid min-w-0 flex-1">
      <span class="text-text-3 text-xs">{{ t('deploy.live.label') }}</span>
      <span class="text-text truncate font-semibold" :title="live?.releaseId">{{ title }}</span>
    </span>
    <CommonMetaLine v-if="live" class="shrink-0 text-xs" data-testid="deploy.toolbar.live.facts">
      <span v-if="live.sha" class="font-mono" translate="no">{{ shortSha(live.sha) }}</span>
      <span v-if="live.branch && live.branch !== title" translate="no">{{ live.branch }}</span>
      <span v-if="live.by" class="max-w-40 truncate" translate="no">{{ live.by }}</span>
      <span v-if="when" class="tabular-nums">{{ when }}</span>
    </CommonMetaLine>
  </CommonCard>
</template>
