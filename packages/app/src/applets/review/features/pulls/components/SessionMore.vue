<script setup lang="ts">
import type { PullDetail, ReviewRole, ReviewSession } from '@suite/contracts';
import { CommonMoreFold, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { sha7 } from '../composables/model';
import { useSessionStore } from '../stores/session';
import ModePicker from './ModePicker.vue';

// What the session page folds away (UI design pass, board AirSession: details under "More"): the pull request's
// author, branches, head commit, commit and file counts, the session's mode (another one starts it over, Phase 3 plan
// §3.2.3) and browser (remembered; posted with the results), the OS, and the pull request's description.
// `plain` (product mode) shows no commit. Its name says what it holds (hunt 6, design call 5): the pull request's details,
// and once a session has started, its mode (not an exploratory one's) and browser.
const props = defineProps<{ pull: PullDetail; session: ReviewSession | null; plain?: boolean }>();
const { t } = useI18n();
const shell = useShell();
const sessions = useSessionStore();

/** Browsers people test in; the choice is posted with the results. */
const BROWSERS = ['Chrome', 'Safari', 'Firefox', 'Edge', 'Arc', 'Brave', 'Opera'];

const readOnly = computed(() => props.session?.state === 'superseded');
const label = computed(() =>
  t(
    props.session === null
      ? 'review.session.moreDetails'
      : props.session.explore
        ? 'review.session.moreExplore'
        : 'review.session.more',
  ),
);
const browsers = computed(() => {
  const current = props.session?.environment.browser ?? null;
  return current === null || BROWSERS.includes(current) ? BROWSERS : [current, ...BROWSERS];
});
const browser = computed({
  get: () => props.session?.environment.browser ?? '',
  set: (value: unknown) => void sessions.setBrowser(typeof value === 'string' && value !== '' ? value : null),
});

/** Phase 3 plan §3.2.3: another mode means Start over, after the tester confirms. */
async function switchMode(mode: ReviewRole): Promise<void> {
  const confirmed = await shell.dialogs.confirm({
    title: t('review.mode.switchTitle', { mode: t(`review.mode.${mode}`) }),
    message: t('review.mode.switchMessage'),
    confirmLabel: t('review.mode.switchConfirm'),
  });
  if (confirmed) await sessions.startOver(undefined, mode);
}
</script>

<template>
  <CommonMoreFold :label="label" data-testid="review.session.more">
    <div class="grid gap-4 pt-2 text-sm">
      <ul
        class="text-text-2 flex flex-wrap items-center gap-x-1.5 [&>li+li]:before:mr-1.5 [&>li+li]:before:content-['·']"
        data-testid="review.session.details"
      >
        <li>
          {{ pull.fork ? t('review.session.forkAuthor', { author: pull.author.login }) : pull.author.login }}
        </li>
        <li class="font-mono text-xs">
          {{ t('review.session.branches', { head: pull.headRef, base: pull.baseRef }) }}
        </li>
        <li v-if="!plain" class="font-mono text-xs" data-testid="review.session.head">
          {{ sha7(pull.headSha) }}
        </li>
        <li>{{ t('review.session.commits', { n: pull.commits }, pull.commits) }}</li>
        <li>{{ t('review.session.files', { n: pull.changedFiles }, pull.changedFiles) }}</li>
      </ul>
      <template v-if="session">
        <ModePicker
          v-if="!session.explore"
          :model-value="session.mode"
          :disabled="readOnly"
          @update:model-value="switchMode"
        />
        <div class="flex flex-wrap items-center gap-2">
          <label for="review-browser" class="text-text-2 text-xs">{{
            t('review.checklist.browserLabel')
          }}</label>
          <CommonNativeSelect
            id="review-browser"
            v-model="browser"
            class="w-36 text-xs"
            :disabled="readOnly"
            :title="readOnly ? t('review.why.superseded') : undefined"
            data-testid="review.checklist.browser"
          >
            <CommonNativeSelectOption value="">{{
              t('review.checklist.browserNone')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="name in browsers" :key="name" :value="name">{{
              name
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
          <span class="text-text-3 text-xs" data-testid="review.checklist.os">{{
            session.environment.os
          }}</span>
        </div>
      </template>
      <div v-if="pull.body" class="grid gap-1" data-testid="review.session.description">
        <h3 class="text-text-3 text-xs font-medium">{{ t('review.session.description') }}</h3>
        <p class="text-text-2 text-xs break-words whitespace-pre-wrap">{{ pull.body }}</p>
      </div>
    </div>
  </CommonMoreFold>
</template>
