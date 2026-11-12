<script setup lang="ts">
import type { DeployTarget } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { destructiveMigrations, pendingNote, usePending } from '../composables/pending';
import { shortSha } from '../composables/view';
import { useTargetsStore } from '../stores/targets';

// "Waiting to go out from <branch>" (UI design pass, board OrbEnv; deploy.pending): each commit not live yet with its
// author, a migration that can delete data said in amber words on its commit, "N more" past the list's bound, and one
// quiet line saying the list comes from this machine's copy of the branch. Without a list, one quiet line says why and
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
  <section
    v-if="data || pending.failure.value"
    class="flex flex-col"
    aria-labelledby="deploy-pending-title"
    data-testid="deploy.pending"
  >
    <h2 id="deploy-pending-title" class="text-text-3 pb-1.5 text-xs font-medium">
      {{ t('deploy.pending.title', { branch }) }}
    </h2>
    <p v-if="!data" class="text-text-3 text-xs" data-testid="deploy.pending.failed">
      {{ t('deploy.pending.failed', { reason: pending.failure.value }) }}
    </p>
    <p v-else-if="note" class="text-text-3 text-xs" data-testid="deploy.pending.note">
      {{ t(note, { branch, sha: shortSha(data.live?.sha ?? null) }) }}
    </p>
    <template v-else>
      <ul class="flex flex-col" aria-labelledby="deploy-pending-title" data-testid="deploy.pending.list">
        <li
          v-for="{ commit, destructive } in commits"
          :key="commit.sha"
          class="border-line-faint flex min-h-[46px] items-center gap-4 border-b py-2 text-sm"
        >
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="text-text truncate" :title="commit.subject">{{ commit.subject }}</span>
            <span v-if="destructive" class="text-warning text-xs" data-testid="deploy.pending.destructive">{{
              t('deploy.pending.destructive', destructive, destructive.n)
            }}</span>
          </span>
          <span class="text-text-3 shrink-0 text-xs">{{ commit.author }}</span>
        </li>
      </ul>
      <p v-if="data.moreCommits > 0" class="text-text-3 pt-2 text-xs" data-testid="deploy.pending.more">
        {{ t('deploy.pending.more', { n: data.moreCommits }, data.moreCommits) }}
      </p>
    </template>
    <p v-if="data?.status === 'listed'" class="text-text-3 pt-2 text-xs" data-testid="deploy.pending.source">
      {{ t('deploy.pending.source', { branch }) }}
    </p>
  </section>
</template>
