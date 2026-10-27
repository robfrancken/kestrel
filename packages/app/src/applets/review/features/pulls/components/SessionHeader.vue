<script setup lang="ts">
import type { PullDetail } from '@suite/contracts';
import { ExternalLink, Link } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useI18n } from 'vue-i18n';

import StatusPill from '#app/shared/components/StatusPill.vue';
import { useHostText } from '../composables/nouns';
import { sha7 } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// The session panel's header (review design §4.1): the title, author, branches, head commit, commit and file counts,
// Open on GitHub, and Copy link (Phase 2 plan §3.8): a link that opens the pull request for testing.
// Phase 3 plan §3.2.3: `plain` (product mode) shows no commit.
defineProps<{ pull: PullDetail; plain?: boolean }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();
</script>

<template>
  <header class="border-line grid shrink-0 gap-1 border-b px-4 py-3" data-testid="review.session.header">
    <div class="flex min-w-0 items-start gap-2">
      <h2 class="text-title min-w-0 flex-1">
        <span class="text-text-3 font-mono font-normal">{{
          ht('review.pull.number', { n: pull.number })
        }}</span>
        {{ pull.title }}
      </h2>
      <StatusPill v-if="pull.draft" tone="neutral" :label="t('review.pull.pill.draft')" />
      <CommonButton
        variant="outline"
        size="xs"
        class="shrink-0"
        data-testid="review.session.copyLink"
        @click="sessions.copyLink()"
      >
        <Link class="size-3.5" aria-hidden="true" />
        {{ t('review.session.copyLink') }}
      </CommonButton>
      <CommonButton
        variant="outline"
        size="xs"
        class="shrink-0"
        data-testid="review.session.openOnGitHub"
        @click="store.openLink(pull.url)"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />
        {{ ht('review.command.openOnGitHub') }}
      </CommonButton>
    </div>
    <ul
      class="text-text-2 flex flex-wrap items-center gap-x-1.5 text-xs [&>li+li]:before:mr-1.5 [&>li+li]:before:content-['·']"
    >
      <li>
        {{ pull.fork ? t('review.session.forkAuthor', { author: pull.author.login }) : pull.author.login }}
      </li>
      <li class="font-mono">
        {{ t('review.session.branches', { head: pull.headRef, base: pull.baseRef }) }}
      </li>
      <li v-if="!plain" class="font-mono" data-testid="review.session.head">{{ sha7(pull.headSha) }}</li>
      <li>{{ t('review.session.commits', { n: pull.commits }, pull.commits) }}</li>
      <li>{{ t('review.session.files', { n: pull.changedFiles }, pull.changedFiles) }}</li>
    </ul>
  </header>
</template>
