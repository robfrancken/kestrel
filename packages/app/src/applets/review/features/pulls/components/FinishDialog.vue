<script setup lang="ts">
import {
  SUMMARY_MAX,
  toSuiteError,
  VERDICTS,
  verdictBlocks,
  type ReviewSubmission,
  type SubmitPreview,
  type SuiteError,
  type Verdict,
} from '@suite/contracts';
import { ExternalLink, Rocket } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonLabel,
  CommonRadioGroup,
  CommonRadioGroupItem,
  CommonSpinner,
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
import { defaultVerdict, sha7 } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';

// The finish dialog (review design §3.5, §4.1): a verdict (choices that can't be made say why), the tester's summary,
// the preview's warnings, and exactly what will be posted as text (review, check run or status, comment). Post sends
// that preview by its hash; when the head moved it reads "Post for <tested> anyway" and acknowledges it. After
// posting: links to what was posted, or Retry the rest for a partial sign-off.
const { t } = useI18n();
const store = useReviewStore();
const sessions = useSessionStore();

const PREVIEW_MS = 300;
const PREVIEW_TEXT =
  'bg-surface-1 text-text max-h-64 overflow-auto rounded-[var(--suite-radius-control)] p-2 font-mono text-xs whitespace-pre-wrap';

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
  if (!shown || !session.value) return;
  verdict.value = defaultVerdict(session.value);
  summary.value = '';
  preview.value = null;
  postError.value = null;
  notice.value = null;
  tab.value = 'review';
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
const recordLabel = computed(() =>
  preview.value?.record.kind === 'status' ? t('review.finish.tab.status') : t('review.finish.tab.checkRun'),
);
const recordText = computed(() => {
  const record = preview.value?.record;
  if (!record) return '';
  if (record.kind === 'checkRun')
    return `${t('review.finish.record.checkRun', { name: record.name, conclusion: record.conclusion })}\n${record.title}\n\n${record.summary}`;
  if (record.kind === 'status')
    return t('review.finish.record.status', {
      context: record.context,
      state: record.state,
      description: record.description,
    });
  return t('review.finish.record.none');
});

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
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-2xl" data-testid="review.finish.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.finish.title') }}</CommonDialogTitle>
        <CommonDialogDescription v-if="session">{{
          t('review.finish.description', { number: session.number, sha: sha7(session.testedSha) })
        }}</CommonDialogDescription>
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

      <div v-else-if="session && blocks" class="grid min-h-0 gap-3 overflow-y-auto">
        <CommonRadioGroup
          class="grid gap-1.5"
          :model-value="verdict"
          :aria-label="t('review.finish.verdictLabel')"
          @update:model-value="choose"
        >
          <div v-for="value in VERDICTS" :key="value" class="flex items-start gap-2">
            <CommonRadioGroupItem
              :id="`review-verdict-${value}`"
              :value="value"
              :disabled="blocks[value] !== null"
              :aria-describedby="blocks[value] ? `review-verdict-${value}-why` : undefined"
              class="mt-0.5"
              :data-testid="`review.finish.verdict.${value}`"
            />
            <div class="grid gap-0.5">
              <CommonLabel :for="`review-verdict-${value}`" class="font-normal">{{
                t(`review.verdict.${value}`)
              }}</CommonLabel>
              <span
                v-if="blocks[value]"
                :id="`review-verdict-${value}-why`"
                class="text-text-3 text-xs"
                :data-testid="`review.finish.verdict.${value}.why`"
                >{{ t(`review.finish.block.${blocks[value]}`) }}</span
              >
            </div>
          </div>
        </CommonRadioGroup>

        <div class="grid gap-1.5">
          <CommonLabel for="review-finish-summary">{{ t('review.finish.summaryLabel') }}</CommonLabel>
          <CommonTextarea
            id="review-finish-summary"
            v-model="summary"
            rows="3"
            :maxlength="SUMMARY_MAX"
            class="text-sm"
            :placeholder="t('review.finish.summaryPlaceholder')"
            data-testid="review.finish.summary"
          />
        </div>

        <ul
          v-if="preview && preview.warnings.length > 0"
          class="grid gap-1"
          data-testid="review.finish.warnings"
        >
          <li
            v-for="warning in preview.warnings"
            :key="warning"
            class="bg-warning-soft text-text rounded-[var(--suite-radius-control)] px-2 py-1.5 text-xs"
            :data-testid="`review.finish.warning.${warning}`"
          >
            {{
              t(`review.finish.warning.${warning}`, {
                head: sha7(preview.headSha),
                tested: sha7(preview.testedSha),
              })
            }}
          </li>
        </ul>

        <p v-if="notice" class="text-text text-xs" role="status" data-testid="review.finish.notice">
          {{ notice }}
        </p>
        <ErrorBlock v-if="previewError" :error="previewError" :title="t('review.finish.previewError')" />
        <ErrorBlock v-if="postError" :error="postError" :title="t('review.finish.postError')" />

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
              <pre :class="PREVIEW_TEXT">{{ recordText }}</pre>
            </CommonTabsContent>
            <CommonTabsContent value="comment" data-testid="review.finish.text.comment">
              <pre :class="PREVIEW_TEXT">{{ preview.comment.body }}</pre>
            </CommonTabsContent>
          </template>
        </CommonTabs>
      </div>

      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="review.finish.close" @click="open = false">{{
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
          :disabled="posting"
          data-testid="review.finish.retry"
          @click="retry"
          >{{ t('review.finish.retry') }}</CommonButton
        >
        <CommonButton
          v-else-if="!submission"
          :disabled="!preview || previewing || posting"
          data-testid="review.finish.post"
          @click="post"
          >{{
            stale && session
              ? t('review.finish.postAnyway', { sha: sha7(session.testedSha) })
              : t('review.finish.post')
          }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
