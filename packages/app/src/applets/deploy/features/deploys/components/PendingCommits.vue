<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { CommonBadge, CommonListCard, CommonListRow } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { destructiveMigrations, pendingNote, usePending } from '../composables/pending';
import { shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';
import PersonAvatar from './PersonAvatar.vue';

// "Waiting to go out" (UI design pass v2, board OrbEnv; deploy.pending): a list card of the commits not live yet, each
// with its author's avatar, its SHA in grey and a red "Deletes data" badge on a commit whose migration can (the
// migration named in its tooltip), "N more" past the list's bound, and one quiet line saying the list comes from this
// machine's copy of the branch. Without a list, one quiet line says why and
// what to do about it.
const props = defineProps<{ target: DeployTarget }>();
const { t } = useI18n();
const store = useTargetsStore();
const pending = usePending(
  () => store.projectId,
  () => props.target,
);

const data = computed(() => pending.data.value);
const branch = computed(() => data.value?.branch ?? props.target.settings?.branch ?? '');
const note = computed(() => (data.value ? pendingNote(data.value) : null));
const commits = computed(() =>
  (data.value?.commits ?? []).map((commit) => ({ commit, destructive: destructiveMigrations(commit) })),
);
</script>

<template>
  <CommonListCard
    v-if="data || pending.failure.value"
    :title="t('deploy.pending.title')"
    :count="data && !note ? commits.length + data.moreCommits : undefined"
    data-testid="deploy.pending"
  >
    <p v-if="!data" class="text-text-3 px-3 text-xs" data-testid="deploy.pending.failed">
      {{ t('deploy.pending.failed', { reason: pending.failure.value }) }}
    </p>
    <p v-else-if="note" class="text-text-3 px-3 text-xs" data-testid="deploy.pending.note">
      {{ t(note, { branch, sha: shortSha(data.live?.sha ?? null) }) }}
    </p>
    <template v-else>
      <ul class="flex flex-col" data-testid="deploy.pending.list">
        <li v-for="{ commit, destructive } in commits" :key="commit.sha">
          <CommonListRow :title="commit.subject">
            <template #lead><PersonAvatar :name="commit.author" /></template>
            <template #meta>
              <span class="text-text-3 font-mono text-xs" translate="no">{{ shortSha(commit.sha) }}</span>
              <CommonBadge
                v-if="destructive"
                tone="danger"
                :title="t('deploy.pending.destructive', destructive, destructive.n)"
                data-testid="deploy.pending.destructive"
                >{{ t('deploy.pending.deletesData') }}</CommonBadge
              >
            </template>
          </CommonListRow>
        </li>
      </ul>
      <p v-if="data.moreCommits > 0" class="text-text-3 px-3 pt-1 text-xs" data-testid="deploy.pending.more">
        {{ t('deploy.pending.more', { n: data.moreCommits }, data.moreCommits) }}
      </p>
    </template>
    <p
      v-if="data?.status === 'listed'"
      class="text-text-3 px-3 pt-2 text-xs"
      data-testid="deploy.pending.source"
    >
      {{ t('deploy.pending.source', { branch }) }}
    </p>
  </CommonListCard>
</template>
