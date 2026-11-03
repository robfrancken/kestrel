<script setup lang="ts">
import { repoSlug, type ReviewFinding } from '@suite/contracts';
import { ExternalLink, Send } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { useFindingsStore } from '../stores/findings';
import { useReviewStore } from '../stores/review';

// Posting a finding (capture and snapshot design §8.3; WP 14.14b): Preview as a comment or as an issue shows exactly
// what would be posted, the issue's one-line title and the body, as text, with its warnings (the App's Issues
// permission, issues turned off, posted before, the head moved). Post, on a press only, sends that preview's hash; a
// preview the core no longer matches is shown again instead. An issue's Post names the repository and says who sees
// it. A post that failed once its request may have gone out is never retried: it says so, beside Post, until a post
// of that finding succeeds (reviews of #393 and #396). Each posted comment or issue opens in the user's browser,
// through main, which opens https pages only.
defineProps<{ finding: ReviewFinding; readOnly: boolean }>();
const { t, locale } = useI18n();
const ht = useHostText();
const when = (at: string): string =>
  new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));
const findings = useFindingsStore();
const preview = computed(() => findings.preview);
const review = useReviewStore();
/** Post names what it does: a comment, or an issue in the repository by name when it is known (audit item 55). */
const postLabel = computed(() => {
  const shown = preview.value;
  if (shown?.as === 'issue' && review.repository)
    return t('review.finding.post.confirm.issueIn', { repository: repoSlug(review.repository) });
  return ht(`review.finding.post.confirm.${shown?.as ?? 'comment'}`);
});
</script>

<template>
  <section class="grid gap-2" data-testid="review.finding.post">
    <h4 class="text-text-2 text-xs font-medium">{{ t('review.finding.post.heading') }}</h4>
    <ul v-if="finding.posted.length > 0" class="grid gap-1" data-testid="review.finding.posted">
      <li v-for="(posted, index) in finding.posted" :key="posted.url" class="flex items-center gap-2 text-xs">
        <span class="text-text-2 min-w-0 flex-1 truncate">{{
          ht(`review.finding.posted.as.${posted.as}`, { at: when(posted.at) })
        }}</span>
        <CommonButton
          size="xs"
          variant="ghost"
          :data-testid="`review.finding.posted.${index}.open`"
          @click="findings.openPosted(posted.url)"
        >
          <ExternalLink class="size-3" aria-hidden="true" />
          {{ t('review.finding.posted.open') }}
        </CommonButton>
      </li>
    </ul>
    <div v-if="!readOnly" class="flex flex-wrap gap-2">
      <CommonButton
        size="sm"
        :variant="preview?.as === 'comment' ? 'secondary' : 'outline'"
        data-testid="review.finding.preview.comment"
        @click="findings.previewAs('comment')"
        >{{ ht('review.finding.post.previewComment') }}</CommonButton
      >
      <CommonButton
        size="sm"
        :variant="preview?.as === 'issue' ? 'secondary' : 'outline'"
        data-testid="review.finding.preview.issue"
        @click="findings.previewAs('issue')"
        >{{ t('review.finding.post.previewIssue') }}</CommonButton
      >
    </div>
    <p
      v-if="findings.postUnsure && (!preview || readOnly)"
      class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
      role="alert"
      data-testid="review.finding.post.unsure"
    >
      {{ ht('review.finding.post.unsure') }}
    </p>
    <div v-if="preview && !readOnly" class="grid gap-2" data-testid="review.finding.preview">
      <p
        v-if="findings.previewChanged"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
        role="alert"
        data-testid="review.finding.preview.changed"
      >
        {{ t('review.finding.post.changed') }}
      </p>
      <ul v-if="preview.warnings.length > 0" class="grid gap-1" data-testid="review.finding.preview.warnings">
        <li
          v-for="warning in preview.warnings"
          :key="warning"
          class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-1.5 text-xs"
          :data-testid="`review.finding.preview.warning.${warning}`"
        >
          {{ ht(`review.finding.warning.${warning}`) }}
        </li>
      </ul>
      <p
        v-if="preview.title !== null"
        class="text-text text-sm font-medium"
        data-testid="review.finding.preview.title"
      >
        {{ preview.title }}
      </p>
      <pre
        class="bg-surface-2 text-text-2 max-h-64 overflow-auto rounded-md px-2 py-1.5 font-mono text-xs whitespace-pre-wrap"
        tabindex="0"
        :aria-label="t('review.finding.post.body')"
        data-testid="review.finding.preview.body"
        v-text="preview.body"
      />
      <!-- Beside Post: the last post of this finding may have gone out, so this one may file it again (#396, 1). -->
      <p
        v-if="findings.postUnsure"
        class="bg-warning-soft text-text rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
        role="alert"
        data-testid="review.finding.post.unsure"
      >
        {{ ht('review.finding.post.unsure') }}
      </p>
      <CommonButton
        class="justify-self-start"
        :disabled="findings.busy"
        :title="findings.busy ? t('review.why.posting') : undefined"
        data-testid="review.finding.postConfirm"
        @click="findings.post()"
      >
        <Send class="size-3.5" aria-hidden="true" />
        {{ postLabel }}
      </CommonButton>
      <p
        v-if="preview.as === 'issue'"
        class="text-text-3 text-xs"
        data-testid="review.finding.post.issueHint"
      >
        {{ ht('review.finding.post.issueHint') }}
      </p>
    </div>
  </section>
</template>
