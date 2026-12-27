<script setup lang="ts">
import {
  repoSlug,
  SUMMARY_MAX,
  toSuiteError,
  VERDICTS,
  verdictBlocks,
  type ReviewSubmission,
  type SubmitPreview,
  type SuiteError,
  type Verdict,
} from '@suite/contracts';
import { ExternalLink, Rocket, Send } from '@lucide/vue';
import {
  CommonAvatar,
  CommonAvatarFallback,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonMoreFold,
  CommonProgressRing,
  CommonRadioCardGroup,
  CommonRadioGroupItem,
  CommonSpinner,
  CommonStatusLine,
  CommonTabs,
  CommonTabsContent,
  CommonTabsList,
  CommonTabsTrigger,
  CommonTextarea,
} from '@suite/ui-kit';
import { useDebounceFn } from '@vueuse/core';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useHostText } from '../composables/nouns';
import { defaultVerdict, resultCounts, resultsLabel, sha7 } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { PREVIEW_TEXT } from './preview';
import RecordText from './RecordText.vue';
import ResultBadges from './ResultBadges.vue';
import ResultsBar from './ResultsBar.vue';

// The finish dialog (review design §3.5, §4.1; UI design pass v2, board AirFinish): the pull request
// and its author and branch; how the steps went as a card (a ring, the bar, a badge per result, and the sentence for
// screen readers); three verdicts as pick cards named as everywhere else (Approve, Request changes, Comment: the words
// of what is posted), Request changes in red once picked (choices that can't be made say why); a note for the author in its own card; the preview's warnings; and one line on where it is posted, as whom, who sees it, and that it replaces the earlier summary comment or
// withdraws an approval when it does (UI clarity audit items 50–51). Exactly what will be posted (review, check run or
// status, comment) folds under "See exactly what's posted". Post sends that preview by its hash; when the head moved
// it reads "Post for <tested> anyway" and acknowledges it. After posting: links to what was posted, or Retry the rest
// for a partial sign-off.
const { t, locale } = useI18n();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();

const PREVIEW_MS = 300;

const open = computed({
  get: () => sessions.finishOpen && sessions.session !== null,
  set: (value: boolean) => {
    sessions.finishOpen = value;
  },
});
const session = computed(() => sessions.session);
const blocks = computed(() => (session.value ? verdictBlocks(session.value) : null));

const verdict = shallowRef<Verdict>('comment');
const summary = shallowRef('');
const preview = shallowRef<SubmitPreview | null>(null);
const previewError = shallowRef<SuiteError | null>(null);
const previewing = shallowRef(false);
const posting = shallowRef(false);
// Why Post is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const postWhy = computed(() => {
  if (posting.value) return t('review.why.posting');
  if (previewing.value) return t('review.why.previewing');
  if (preview.value) return undefined;
  return previewError.value ? t('review.why.noPreview') : t('review.why.previewing');
});
const postError = shallowRef<SuiteError | null>(null);
const notice = shallowRef<string | null>(null);
const submission = shallowRef<ReviewSubmission | null>(null);
const tab = shallowRef<'review' | 'record' | 'comment'>('review');
let request = 0;

async function loadPreview(): Promise<void> {
  if (!session.value) return;
  const mine = ++request;
  previewing.value = true;
  try {
    const shown = await sessions.preview(verdict.value, summary.value);
    if (mine !== request) return;
    preview.value = shown;
    previewError.value = null;
  } catch (error) {
    if (mine !== request) return;
    preview.value = null;
    previewError.value = toSuiteError(error);
  } finally {
    if (mine === request) previewing.value = false;
  }
}
const previewSoon = useDebounceFn(() => void loadPreview(), PREVIEW_MS);

watch(open, (shown) => {
  if (!session.value) return;
  if (!shown) {
    // Keep testing keeps the verdict and the note for this session; posting a sign-off drops them (session store).
    if (submission.value === null)
      sessions.finishDraft = { sessionId: session.value.id, verdict: verdict.value, summary: summary.value };
    return;
  }
  const draft = sessions.finishDraft?.sessionId === session.value.id ? sessions.finishDraft : null;
  verdict.value =
    draft && blocks.value?.[draft.verdict] === null ? draft.verdict : defaultVerdict(session.value);
  summary.value = draft?.summary ?? '';
  preview.value = null;
  postError.value = null;
  notice.value = null;
  tab.value = 'review';
  previewShown.value = false;
  // A sign-off that stopped part-way comes back to Retry the rest.
  const latest = session.value.submissions.at(-1) ?? null;
  submission.value = latest?.state === 'partial' ? latest : null;
  if (submission.value === null) void loadPreview();
});
watch(verdict, () => void loadPreview());
watch(summary, () => {
  preview.value = null;
  void previewSoon();
});

const stale = computed(() => preview.value?.warnings.includes('headMoved') ?? false);
/** Post names where it posts; the line above it says as whom (UI clarity audit item 50). */
const postLabel = computed(() =>
  stale.value && session.value
    ? t('review.finish.postAnyway', { sha: sha7(session.value.testedSha) })
    : ht('review.finish.post'),
);
/** How the steps went: "Of 7 steps, 2 passed, 1 failed and 4 weren't tested." */
const counts = computed(() => resultCounts(session.value?.steps ?? []));
const tally = computed(() => {
  const counts = resultCounts(session.value?.steps ?? []);
  const parts = (['pass', 'fail', 'blocked', 'na'] as const)
    .filter((result) => counts[result] > 0)
    .map((result) => t(`review.steps.${result}`, { n: counts[result] }));
  if (counts.left > 0) parts.push(t('review.steps.untested', { n: counts.left }, counts.left));
  const list = new Intl.ListFormat(locale.value, { type: 'conjunction' }).format(parts);
  return t('review.steps.sentence', { total: counts.total, parts: list }, counts.total);
});
const previewShown = shallowRef(false);
const recordLabel = computed(() =>
  preview.value?.record.kind === 'status' ? t('review.finish.tab.status') : t('review.finish.tab.checkRun'),
);
/** The initials of a login, for an avatar: the login is the name the host gives. */
const initials = (login: string): string => login.slice(0, 2).toUpperCase();

function choose(value: unknown): void {
  if (typeof value === 'string' && (VERDICTS as readonly string[]).includes(value))
    verdict.value = value as Verdict;
}

async function send(action: () => Promise<ReviewSubmission>): Promise<void> {
  posting.value = true;
  postError.value = null;
  notice.value = null;
  try {
    submission.value = await action();
  } catch (error) {
    const e = toSuiteError(error);
    if (e.code === 'PREVIEW_REQUIRED' || e.code === 'REVIEW_STALE') {
      // What would be posted changed, or the head moved since the preview: show the new one before anything goes.
      notice.value = t(e.code === 'REVIEW_STALE' ? 'review.finish.stale' : 'review.finish.changed');
      await loadPreview();
    } else postError.value = e;
  } finally {
    posting.value = false;
  }
}

function post(): void {
  const shown = preview.value;
  if (shown) void send(() => sessions.post(shown.previewHash, stale.value));
}

function retry(): void {
  const partial = submission.value;
  if (partial) void send(() => sessions.retry(partial.id));
}

/** Deploy this… (Phase 2 plan §3.7): an Approve posted, with the window's Project and the deploy applet there. */
const deployable = computed(() => {
  const posted = submission.value;
  return (
    posted?.state === 'posted' &&
    posted.verdict === 'approve' &&
    sessions.deployProject().projectId !== undefined
  );
});

const links = computed(() => {
  const posted = submission.value;
  if (!posted) return [];
  return [
    { part: 'review', url: posted.review?.url ?? null },
    { part: 'record', url: posted.record?.url ?? null, kind: posted.record?.kind },
    { part: 'comment', url: posted.comment?.url ?? null },
  ].filter((link): link is { part: string; url: string; kind?: 'checkRun' | 'status' } => link.url !== null);
});
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent
      class="bg-background flex max-h-[90vh] flex-col gap-4 sm:max-w-[820px]"
      data-testid="review.finish.dialog"
    >
      <CommonDialogHeader class="flex-row items-center gap-3.5 text-left">
        <div class="grid min-w-0 gap-1.5">
          <CommonDialogTitle v-if="session" class="text-[calc(var(--suite-ui-font-size)*22/14)]">{{
            t('review.finish.title', { number: ht('review.pull.number', { n: session.number }) })
          }}</CommonDialogTitle>
          <div v-if="session" class="text-text-2 flex flex-wrap items-center gap-2 text-xs">
            <span class="flex items-center gap-1.5">
              <CommonAvatar class="size-[18px] shrink-0" aria-hidden="true">
                <CommonAvatarFallback class="bg-info text-background text-[8px] font-semibold">{{
                  initials(session.author)
                }}</CommonAvatarFallback>
              </CommonAvatar>
              <span class="font-mono" translate="no">{{ session.author }}</span>
            </span>
            <CommonChip v-if="sessions.detail" mono translate="no">{{ sessions.detail.headRef }}</CommonChip>
          </div>
          <CommonDialogDescription v-if="session" class="sr-only" data-testid="review.finish.tally">{{
            tally
          }}</CommonDialogDescription>
        </div>
      </CommonDialogHeader>

      <div v-if="submission && session" class="grid gap-3" data-testid="review.finish.result">
        <p class="text-text text-sm" role="status">
          {{
            submission.state === 'posted'
              ? t('review.finish.posted', { verdict: t(`review.verdict.${submission.verdict}`) })
              : t('review.finish.partial')
          }}
        </p>
        <ErrorBlock
          v-if="submission.state === 'partial' && submission.error"
          :error="submission.error"
          :title="t('review.finish.partialError')"
        />
        <div class="flex flex-wrap gap-2">
          <CommonButton
            v-for="link in links"
            :key="link.part"
            variant="outline"
            size="xs"
            :data-testid="`review.finish.link.${link.part}`"
            @click="store.openLink(link.url)"
          >
            <ExternalLink class="size-3.5" aria-hidden="true" />
            {{
              link.part === 'record'
                ? t(link.kind === 'status' ? 'review.finish.link.status' : 'review.finish.link.checkRun')
                : t(`review.finish.link.${link.part}`)
            }}
          </CommonButton>
        </div>
        <ErrorBlock v-if="postError" :error="postError" :title="t('review.finish.postError')" />
      </div>

      <div v-else-if="session && blocks" class="-mx-1 grid min-h-0 gap-4 overflow-y-auto px-1 pb-1">
        <CommonCard
          v-if="counts.total > 0"
          class="flex-row items-center gap-4 px-4 py-4"
          data-testid="review.finish.summaryCard"
        >
          <CommonProgressRing
            :value="counts.total - counts.left"
            :max="counts.total"
            :size="52"
            :aria-label="resultsLabel(counts, t, locale)"
          />
          <div class="grid min-w-0 flex-1 gap-2.5">
            <ResultsBar :counts="counts" />
            <ResultBadges :counts="counts" untested prefix="review.finish.count" />
          </div>
        </CommonCard>

        <div class="grid gap-2">
          <span
            id="review-verdict-label"
            class="text-text-3 text-xs font-medium tracking-[0.04em] uppercase"
            >{{ t('review.finish.verdictLabel') }}</span
          >
          <CommonRadioCardGroup
            :model-value="verdict"
            aria-labelledby="review-verdict-label"
            class="grid gap-3 sm:grid-cols-3"
            @update:model-value="choose"
          >
            <label
              v-for="value in VERDICTS"
              :key="value"
              :for="`review-verdict-${value}`"
              class="bg-background flex cursor-pointer items-start gap-3 rounded-[12px] p-3.5 shadow-[0_0_0_1px_var(--border)] has-disabled:cursor-default has-disabled:opacity-60 dark:bg-card"
              :class="
                value === 'requestChanges'
                  ? 'has-[[role=radio][aria-checked=true]]:bg-danger-soft has-[[role=radio][aria-checked=true]]:shadow-[0_0_0_1.5px_var(--danger)]'
                  : 'has-[[role=radio][aria-checked=true]]:shadow-[0_0_0_1.5px_var(--text)]'
              "
            >
              <span class="grid min-w-0 flex-1 gap-0.5">
                <span class="text-text text-sm font-medium">{{ t(`review.verdict.${value}`) }}</span>
                <span
                  :id="`review-verdict-${value}-hint`"
                  class="text-text-3 text-xs"
                  :data-testid="`review.finish.verdict.${value}.hint`"
                  >{{ ht(`review.finish.verdictHint.${value}`) }}</span
                >
                <span
                  v-if="blocks[value]"
                  class="text-text-3 text-xs"
                  :data-testid="`review.finish.verdict.${value}.why`"
                  >{{ ht(`review.finish.block.${blocks[value]}`) }}</span
                >
              </span>
              <CommonRadioGroupItem
                :id="`review-verdict-${value}`"
                :value="value"
                :disabled="blocks[value] !== null"
                :aria-describedby="`review-verdict-${value}-hint`"
                :class="
                  value === 'requestChanges'
                    ? 'data-[state=checked]:border-danger data-[state=checked]:text-danger'
                    : ''
                "
                :data-testid="`review.finish.verdict.${value}`"
              />
            </label>
          </CommonRadioCardGroup>
        </div>

        <CommonCard class="gap-3 px-4 py-4" data-testid="review.finish.noteCard">
          <div class="flex items-center gap-2">
            <CommonAvatar class="size-[22px] shrink-0" aria-hidden="true">
              <CommonAvatarFallback class="bg-text text-background text-[9px] font-semibold">{{
                initials(store.account?.login ?? '')
              }}</CommonAvatarFallback>
            </CommonAvatar>
            <CommonLabel for="review-finish-summary" class="font-semibold">{{
              t('review.finish.summaryLabel', { author: session.author })
            }}</CommonLabel>
          </div>
          <CommonTextarea
            id="review-finish-summary"
            v-model="summary"
            rows="3"
            :maxlength="SUMMARY_MAX"
            class="bg-surface-2 dark:bg-surface-2 border-0 text-sm shadow-none"
            :placeholder="t('review.finish.summaryPlaceholder')"
            data-testid="review.finish.summary"
          />
        </CommonCard>

        <ul
          v-if="preview && preview.warnings.length > 0"
          class="grid gap-1.5"
          data-testid="review.finish.warnings"
        >
          <li
            v-for="warning in preview.warnings"
            :key="warning"
            :data-testid="`review.finish.warning.${warning}`"
          >
            <CommonStatusLine tone="warning" class="text-text">{{
              ht(`review.finish.warning.${warning}`, {
                head: sha7(preview.headSha),
                tested: sha7(preview.testedSha),
                check: session?.checklist.check ?? '',
                mode: session ? t(`review.mode.${session.mode}`) : '',
              })
            }}</CommonStatusLine>
          </li>
        </ul>

        <p v-if="notice" class="text-text text-sm" role="status" data-testid="review.finish.notice">
          {{ notice }}
        </p>
        <ErrorBlock v-if="previewError" :error="previewError" :title="t('review.finish.previewError')" />
        <ErrorBlock v-if="postError" :error="postError" :title="t('review.finish.postError')" />

        <CommonMoreFold
          v-model:open="previewShown"
          :label="t('review.finish.previewToggle')"
          data-testid="review.finish.preview"
        >
          <CommonTabs v-model="tab" class="min-h-0">
            <CommonTabsList :aria-label="t('review.finish.previewLabel')">
              <CommonTabsTrigger value="review" data-testid="review.finish.preview.review">{{
                t('review.finish.tab.review')
              }}</CommonTabsTrigger>
              <CommonTabsTrigger value="record" data-testid="review.finish.preview.record">{{
                recordLabel
              }}</CommonTabsTrigger>
              <CommonTabsTrigger value="comment" data-testid="review.finish.preview.comment">{{
                t('review.finish.tab.comment')
              }}</CommonTabsTrigger>
            </CommonTabsList>
            <div v-if="!preview" class="text-text-3 flex items-center gap-2 py-4 text-xs">
              <CommonSpinner v-if="previewing" class="size-3.5" />
              {{ previewing ? t('review.finish.previewing') : '' }}
            </div>
            <template v-else>
              <CommonTabsContent value="review" data-testid="review.finish.text.review">
                <pre :class="PREVIEW_TEXT">{{ preview.review.body }}</pre>
              </CommonTabsContent>
              <CommonTabsContent value="record" data-testid="review.finish.text.record">
                <RecordText :class="PREVIEW_TEXT" :record="preview.record" />
              </CommonTabsContent>
              <CommonTabsContent value="comment" data-testid="review.finish.text.comment">
                <pre :class="PREVIEW_TEXT">{{ preview.comment.body }}</pre>
              </CommonTabsContent>
            </template>
          </CommonTabs>
        </CommonMoreFold>
      </div>

      <CommonDialogFooter class="items-center">
        <p
          v-if="preview && !submission && session"
          class="text-text-3 mr-auto max-w-[460px] self-center text-xs"
          data-testid="review.finish.postHint"
        >
          {{
            ht(`review.finish.postHint.${preview.comment.mode}`, {
              login: store.account?.login ?? '',
              repository: repoSlug(session.repository),
            })
          }}
          <template v-if="preview.unapprove">{{ t('review.finish.unapprove') }}</template>
        </p>
        <CommonButton variant="secondary" data-testid="review.finish.close" @click="open = false">{{
          submission?.state === 'posted' ? t('review.finish.done') : t('review.finish.cancel')
        }}</CommonButton>
        <CommonButton
          v-if="deployable && submission"
          data-testid="review.finish.deploy"
          @click="sessions.deploy(submission.sha)"
        >
          <Rocket class="size-3.5" aria-hidden="true" />
          {{ t('review.finish.deploy', { sha: sha7(submission.sha) }) }}
        </CommonButton>
        <CommonButton
          v-if="submission?.state === 'partial'"
          :disabled-reason="posting ? t('review.why.posting') : undefined"
          data-testid="review.finish.retry"
          @click="retry"
          >{{ t('review.finish.retry') }}</CommonButton
        >
        <CommonButton
          v-else-if="!submission"
          :disabled-reason="postWhy"
          data-testid="review.finish.post"
          @click="post"
        >
          <!-- It posts in place: no external-link icon, which means "opens your browser" (hunt 6, design call 14). -->
          <Send class="size-3.5" aria-hidden="true" />
          {{ postLabel }}
        </CommonButton>
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
