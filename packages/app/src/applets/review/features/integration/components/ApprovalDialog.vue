<script setup lang="ts">
import { ClipboardCheck, ExternalLink, GitPullRequest, Play } from '@lucide/vue';
import {
  CommonAvatar,
  CommonAvatarFallback,
  CommonBadge,
  CommonButton,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonIconTile,
  CommonSpinner,
} from '@suite/ui-kit';
import { toSuiteError } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { pullText } from '../composables/verb';
import { STATE_TONES, hostLink, sha7 } from '../composables/view';
import { useApprovalStore } from '../stores/approval';

// The approval view (review Phase 2 plan §3.8, REVIEW-15): whether a commit was signed off, as deploy's gate reads it.
// The state, the summary, the pull request with its base and head, the record and the approver. Review Phase 3 plan
// §3.4: asked with the commit live on the environment, every pull request merged since, with its state and link, and
// the commits no pull request brought. "Approved by" names the newest pull request's approver only, so beside a range
// it shows only when the whole range is approved (security review of #356). Everything from the code host shows as
// text; its links open only on the repository's own host. Test #N opens the pull request's panel
// (review.testPullRequest). Nothing here writes. UI design pass v2, board AirSignoff: the review tile, the asked commit
// or branch and the state as a badge; the pull request as a card with its base and head, the record's conclusion and
// the approver; then the merged range as rows, each with its state badge; Test #N, Open the pull request and Close.
const ctx = useShell();
const { t } = useI18n();
const store = useApprovalStore();

const open = computed({
  get: () => store.request !== null,
  set: (value: boolean) => {
    if (!value) store.close();
  },
});

const asked = computed(() => {
  const ref = store.request?.ref;
  if (ref === undefined) return { title: '', description: '' };
  return 'sha' in ref
    ? {
        title: t('review.approval.title.sha', { sha: sha7(ref.sha) }),
        description: t('review.approval.describe.sha', { sha: sha7(ref.sha) }),
      }
    : {
        title: t('review.approval.title.branch', { branch: ref.branch }),
        description: t('review.approval.describe.branch', { branch: ref.branch }),
      };
});

const status = computed(() => store.status);
const range = computed(() => status.value?.range ?? null);
/** The approver, unless the answer covers a range that isn't approved as a whole. */
const approver = computed(() => {
  const found = status.value;
  if (!found?.approvedBy) return null;
  const ranged = found.range !== null || store.request?.since !== undefined;
  return ranged && found.state !== 'approved' ? null : found.approvedBy;
});
/** Why the range wasn't checked: what is live isn't known, or the walk didn't reach it. */
const rangeReason = computed(() => {
  const since = store.request?.since;
  if (since === null) return t('review.approval.range.unknownLive');
  if (since !== undefined && status.value?.reason === 'rangeTooLarge')
    return t('review.approval.range.tooLarge', { sha: sha7(since) });
  return null;
});
const rangeLink = (url: string): string | null => hostLink(url, status.value?.repository?.host);
/** The asked branch, as a chip beside the title; none for a commit. */
const branch = computed(() => {
  const ref = store.request?.ref;
  return ref !== undefined && 'branch' in ref ? ref.branch : null;
});
/** A record's conclusion as a badge's tone. */
const CONCLUSION_TONE = {
  success: 'success',
  failure: 'danger',
  neutral: 'neutral',
  other: 'neutral',
} as const;
const initials = (login: string): string => login.slice(0, 2).toUpperCase();
const links = computed(() => {
  const host = status.value?.repository?.host;
  return {
    pull: hostLink(status.value?.pull?.url ?? null, host),
    record: hostLink(status.value?.record?.url ?? null, host),
    review: hostLink(approver.value?.url ?? null, host),
  };
});

/** When the record was made, and the base it signed off for when it recorded one. */
const recordWhen = computed(() => {
  const record = status.value?.record;
  if (!record) return '';
  const at = formatDateTime(record.at);
  return record.base === null ? at : `${t('review.approval.recordBase', { base: record.base })} · ${at}`;
});

async function openLink(url: string): Promise<void> {
  try {
    await ctx.platform.openExternal(url);
  } catch (error) {
    ctx.toasts.show({
      kind: 'error',
      title: t('review.approval.openFailed'),
      reason: errorText(toSuiteError(error), ctx.i18n),
    });
  }
}

async function testPull(): Promise<void> {
  const repository = status.value?.repository;
  const pull = status.value?.pull;
  if (!repository || !pull) return;
  store.close();
  await ctx.commands
    .execute('review.testPullRequest', { payload: { pr: pullText(repository, pull.number) } })
    .catch(() => undefined);
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="flex max-h-[90vh] flex-col gap-4 sm:max-w-[620px]"
      data-testid="review.approval.dialog"
    >
      <CommonDialogHeader class="flex-row items-center gap-3.5 text-left">
        <CommonIconTile applet="review" :size="44"><ClipboardCheck aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle class="text-[calc(var(--suite-ui-font-size)*20/14)]">{{
            asked.title
          }}</CommonDialogTitle>
          <CommonDialogDescription class="sr-only">{{ asked.description }}</CommonDialogDescription>
          <div class="flex flex-wrap items-center gap-2">
            <CommonChip v-if="branch" mono translate="no">{{ branch }}</CommonChip>
            <span v-if="status" data-testid="review.approval.state" :data-state="status.state"
              ><CommonBadge :tone="STATE_TONES[status.state]">{{
                t(`review.approval.state.${status.state}`)
              }}</CommonBadge></span
            >
          </div>
        </div>
      </CommonDialogHeader>
      <div class="grid min-h-0 gap-4 overflow-y-auto text-sm">
        <div
          v-if="store.loading"
          class="text-text-3 flex items-center gap-2 py-2 text-xs"
          data-testid="review.approval.loading"
        >
          <CommonSpinner class="size-3.5" />
          {{ t('review.approval.loading') }}
        </div>
        <p
          v-else-if="store.request?.projectId === null"
          class="text-text-2"
          data-testid="review.approval.noProject"
        >
          {{ t('review.approval.noProject') }}
        </p>
        <div v-if="store.error" data-testid="review.approval.error">
          <ErrorBlock :error="store.error" :title="t('review.approval.error')" />
        </div>
        <template v-if="status">
          <p class="text-text-2" data-testid="review.approval.summary">{{ status.summary }}</p>
          <section
            v-if="status.pull"
            class="bg-surface-2 flex items-start gap-3 rounded-[12px] px-3.5 py-3"
            data-testid="review.approval.pull"
          >
            <CommonAvatar v-if="approver" class="mt-0.5 size-[26px] shrink-0" aria-hidden="true">
              <CommonAvatarFallback class="bg-text text-background text-[9px] font-semibold">{{
                initials(approver.login)
              }}</CommonAvatarFallback>
            </CommonAvatar>
            <CommonIconTile v-else applet="review" :size="30"
              ><GitPullRequest aria-hidden="true"
            /></CommonIconTile>
            <div class="grid min-w-0 flex-1 gap-1.5">
              <p class="flex min-w-0 items-center gap-2">
                <span class="text-text truncate font-semibold">{{
                  t('review.approval.pull', { number: status.pull.number, title: status.pull.title })
                }}</span>
                <span class="text-text-3 shrink-0 text-xs">{{
                  t(`review.approval.pullState.${status.pull.state}`)
                }}</span>
              </p>
              <div class="flex flex-wrap items-center gap-1.5">
                <CommonChip mono translate="no">{{
                  t('review.approval.branches', {
                    base: status.pull.baseRef,
                    head: sha7(status.pull.headSha),
                  })
                }}</CommonChip>
                <span v-if="status.record" data-testid="review.approval.record"
                  ><CommonBadge :tone="CONCLUSION_TONE[status.record.conclusion]" :title="recordWhen">{{
                    t('review.approval.record', {
                      kind: t(`review.approval.kind.${status.record.kind}`),
                      name: status.record.name,
                      conclusion: t(`review.approval.conclusion.${status.record.conclusion}`),
                      sha: sha7(status.record.sha),
                    })
                  }}</CommonBadge></span
                >
                <CommonButton
                  v-if="links.record"
                  variant="link"
                  size="xs"
                  class="h-auto p-0 text-xs"
                  data-testid="review.approval.open.record"
                  @click="openLink(links.record)"
                >
                  <ExternalLink class="size-3" aria-hidden="true" />
                  {{ t('review.approval.open.record') }}
                </CommonButton>
              </div>
              <p v-if="status.record" class="text-text-3 text-xs">{{ recordWhen }}</p>
            </div>
            <div
              v-if="approver"
              class="grid shrink-0 justify-items-end gap-0.5 text-xs"
              data-testid="review.approval.approver"
            >
              <span class="text-text-3">{{ t('review.approval.approver', { login: approver.login }) }}</span>
              <span class="text-text-3">{{ formatDateTime(approver.at) }}</span>
              <CommonButton
                v-if="links.review"
                variant="link"
                size="xs"
                class="h-auto p-0 text-xs"
                data-testid="review.approval.open.review"
                @click="openLink(links.review)"
              >
                <ExternalLink class="size-3" aria-hidden="true" />
                {{ t('review.approval.open.review') }}
              </CommonButton>
            </div>
          </section>
          <p v-if="rangeReason" class="text-text-2" data-testid="review.approval.range.reason">
            {{ rangeReason }}
          </p>
          <section v-if="range" class="grid gap-1" data-testid="review.approval.range">
            <p class="text-text-3 text-xs font-medium tracking-[0.04em] uppercase">
              {{
                t(
                  'review.approval.range.title',
                  { count: range.pulls.length, sha: sha7(range.since) },
                  range.pulls.length,
                )
              }}
            </p>
            <ul class="divide-line-faint grid divide-y">
              <li
                v-for="pull in range.pulls"
                :key="pull.number"
                class="flex min-w-0 items-center gap-2.5 py-2.5"
                :data-testid="`review.approval.range.pull.${pull.number}`"
              >
                <CommonIconTile applet="review" :size="30"
                  ><GitPullRequest aria-hidden="true"
                /></CommonIconTile>
                <span class="text-text min-w-0 flex-1 truncate">{{
                  t('review.approval.pull', { number: pull.number, title: pull.title })
                }}</span>
                <span :data-state="pull.state" class="shrink-0">
                  <CommonBadge :tone="STATE_TONES[pull.state]">{{
                    t(`review.approval.state.${pull.state}`)
                  }}</CommonBadge>
                </span>
                <CommonButton
                  v-if="rangeLink(pull.url)"
                  variant="ghost"
                  size="icon-xs"
                  class="text-text-3 shrink-0"
                  :aria-label="t('review.approval.range.open', { number: pull.number })"
                  :title="t('review.approval.range.open', { number: pull.number })"
                  :data-testid="`review.approval.range.open.${pull.number}`"
                  @click="openLink(rangeLink(pull.url)!)"
                >
                  <ExternalLink class="size-3.5" aria-hidden="true" />
                </CommonButton>
              </li>
            </ul>
            <p
              v-if="range.unreviewed > 0"
              class="text-text-2 text-xs"
              data-testid="review.approval.range.unreviewed"
            >
              {{ t('review.approval.range.unreviewed', { count: range.unreviewed }, range.unreviewed) }}
            </p>
            <p
              v-if="range.truncated"
              class="text-text-3 text-xs"
              data-testid="review.approval.range.truncated"
            >
              {{ t('review.approval.range.truncated') }}
            </p>
          </section>
        </template>
      </div>
      <CommonDialogFooter class="items-center">
        <CommonButton
          v-if="status?.pull && status.repository"
          variant="outline"
          data-testid="review.approval.test"
          @click="testPull"
        >
          <Play class="size-3.5" aria-hidden="true" />
          {{ t('review.approval.test', { number: status.pull.number }) }}
        </CommonButton>
        <CommonButton
          v-if="links.pull"
          variant="ghost"
          data-testid="review.approval.open.pull"
          @click="openLink(links.pull)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('review.approval.open.pull') }}
        </CommonButton>
        <CommonButton data-testid="review.approval.close" @click="open = false">{{
          t('review.approval.close')
        }}</CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
