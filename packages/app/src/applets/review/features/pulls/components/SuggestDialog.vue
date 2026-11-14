<script setup lang="ts">
import type { AiContextPart } from '@suite/contracts';
import { Check, Plus } from '@lucide/vue';
import {
  CommonBadge,
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useReviewStore } from '../stores/review';
import { useSuggestStore } from '../stores/suggest';
import { PREVIEW_TEXT } from './preview';

// Suggest steps (review Phase 3 plan §3.2.4): first exactly what would go to the AI, the pull request's title and
// description, its changed file names and the session's step titles, with who it goes to; nothing goes before Send.
// Then the answer, read as at most 10 suggestions shown as text, each with Add. AI that is off or not set up says so,
// with the way to Settings → AI.
const { t } = useI18n();
const review = useReviewStore();
const suggest = useSuggestStore();

const open = computed({
  get: () => suggest.phase !== 'closed',
  set: (value: boolean) => {
    if (!value) suggest.close();
  },
});
const preview = computed(() => suggest.preview);
const to = computed(() => {
  const shown = preview.value;
  if (!shown?.provider) return '';
  return t('review.suggest.to', {
    provider: shown.provider.name,
    host: shown.provider.host,
    model: shown.model ?? '',
  });
});
/** The parts a tester recognises: the instructions are {brand}'s own, shown folded under the text. */
const parts = computed(() => (preview.value?.parts ?? []).filter((part) => part.kind !== 'instructions'));
const partText = (part: AiContextPart): string =>
  t(`review.suggest.part.${part.kind}`, { n: part.count ?? 0 }, part.count ?? 1);

function openSettings(): void {
  suggest.close();
  review.runCommand('settings.open', { section: 'ai' });
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-xl" data-testid="review.suggest.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.suggest.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{
          suggest.phase === 'answered' ? t('review.suggest.answeredIntro') : t('review.suggest.intro')
        }}</CommonDialogDescription>
      </CommonDialogHeader>

      <div class="grid min-h-0 gap-3 overflow-y-auto">
        <div
          v-if="suggest.phase === 'loading'"
          class="text-text-3 flex items-center gap-2 py-2 text-xs"
          data-testid="review.suggest.loading"
        >
          <CommonSpinner class="size-3.5" />
          {{ t('review.suggest.loading') }}
        </div>

        <p
          v-else-if="suggest.phase === 'blocked'"
          class="text-text text-sm"
          data-testid="review.suggest.blocked"
        >
          {{ t(`review.suggest.blocked.${suggest.blocked ?? 'aiDisabled'}`) }}
        </p>

        <template v-else-if="preview && (suggest.phase === 'review' || suggest.phase === 'asking')">
          <p class="text-text-2 text-xs" data-testid="review.suggest.to">{{ to }}</p>
          <ul class="flex flex-wrap gap-1.5" :aria-label="t('review.suggest.partsLabel')">
            <li v-for="part in parts" :key="part.kind">
              <CommonBadge tone="neutral" :dot="false" :data-testid="`review.suggest.part.${part.kind}`">
                {{ partText(part) }}{{ part.truncated ? ` · ${t('review.suggest.cut')}` : '' }}
              </CommonBadge>
            </li>
          </ul>
          <span class="text-text-2 text-xs font-medium">{{ t('review.suggest.sentLabel') }}</span>
          <pre :class="PREVIEW_TEXT" data-testid="review.suggest.sent">{{ preview.user }}</pre>
          <details class="text-xs">
            <summary class="text-text-2 cursor-pointer" data-testid="review.suggest.instructions">
              {{ t('review.suggest.instructions') }}
            </summary>
            <pre :class="PREVIEW_TEXT" class="mt-1.5">{{ preview.system }}</pre>
          </details>
          <p class="text-text-3 text-xs">
            {{ t('review.suggest.tokens', { n: preview.estimatedTokens }) }}
          </p>
          <div
            v-if="suggest.phase === 'asking'"
            class="text-text-3 flex items-center gap-2 text-xs"
            role="status"
            data-testid="review.suggest.asking"
          >
            <CommonSpinner class="size-3.5" />
            {{ t('review.suggest.asking', { provider: preview.provider?.name ?? '' }) }}
          </div>
        </template>

        <template v-else-if="suggest.phase === 'answered'">
          <p
            v-if="suggest.suggestions.length === 0"
            class="text-text-2 text-sm"
            data-testid="review.suggest.none"
          >
            {{ t('review.suggest.none') }}
          </p>
          <ul v-else class="grid gap-2" data-testid="review.suggest.list">
            <li
              v-for="(suggestion, index) in suggest.suggestions"
              :key="suggestion.title"
              class="flex items-start gap-3 rounded-[10px] px-3 py-2.5 shadow-[0_0_0_1px_var(--border)]"
              :data-testid="`review.suggest.item.${index}`"
            >
              <span class="grid min-w-0 flex-1 gap-0.5">
                <span class="text-text text-sm">{{ suggestion.title }}</span>
                <span v-if="suggestion.detail" class="text-text-3 text-xs whitespace-pre-wrap">{{
                  suggestion.detail
                }}</span>
              </span>
              <CommonButton
                v-if="suggest.added.has(suggestion.title)"
                variant="ghost"
                size="sm"
                disabled
                :data-testid="`review.suggest.added.${index}`"
              >
                <Check class="size-3.5" aria-hidden="true" />
                {{ t('review.suggest.added') }}
              </CommonButton>
              <CommonButton
                v-else
                variant="outline"
                size="sm"
                :aria-label="t('review.suggest.addLabel', { title: suggestion.title })"
                :data-testid="`review.suggest.add.${index}`"
                @click="suggest.add(suggestion)"
              >
                <Plus class="size-3.5" aria-hidden="true" />
                {{ t('review.suggest.add') }}
              </CommonButton>
            </li>
          </ul>
        </template>

        <ErrorBlock
          v-if="suggest.phase === 'failed' && suggest.failure"
          :error="suggest.failure"
          :title="t('review.suggest.error.answer')"
        />
      </div>

      <CommonDialogFooter>
        <CommonButton
          v-if="suggest.phase === 'blocked'"
          variant="outline"
          data-testid="review.suggest.settings"
          @click="openSettings"
          >{{ t('review.suggest.openSettings') }}</CommonButton
        >
        <CommonButton
          v-if="suggest.phase === 'failed'"
          variant="outline"
          data-testid="review.suggest.again"
          @click="suggest.ask()"
          >{{ t('review.suggest.again') }}</CommonButton
        >
        <CommonButton
          v-if="suggest.phase === 'asking'"
          variant="secondary"
          data-testid="review.suggest.cancel"
          @click="suggest.cancel()"
          >{{ t('review.suggest.cancel') }}</CommonButton
        >
        <CommonButton
          v-else
          variant="secondary"
          data-testid="review.suggest.close"
          @click="suggest.close()"
          >{{
            suggest.phase === 'answered' ? t('review.suggest.done') : t('review.suggest.close')
          }}</CommonButton
        >
        <CommonButton
          v-if="suggest.phase === 'review'"
          data-testid="review.suggest.send"
          @click="suggest.send()"
          >{{ t('review.suggest.send') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
