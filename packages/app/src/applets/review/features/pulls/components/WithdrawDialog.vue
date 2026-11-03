<script setup lang="ts">
import { toSuiteError, type SuiteError, type WithdrawPreview, type WithdrawRecord } from '@suite/contracts';
import { ExternalLink } from '@lucide/vue';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonSpinner,
} from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useHostText } from '../composables/nouns';
import { sha7 } from '../composables/model';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { PREVIEW_TEXT } from './preview';
import RecordText from './RecordText.vue';

// Withdraw the check… (review Phase 2 plan §3.2): after a retarget, the tester's Approve still passes on the new base,
// since a check belongs to a commit. The dialog previews the one failing record withdrawing posts, as plain text, and
// Withdraw posts exactly that preview by its hash. Nothing is posted before the press.
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();

const open = computed({
  get: () => sessions.withdrawOpen && sessions.session !== null,
  set: (value: boolean) => {
    sessions.withdrawOpen = value;
  },
});
const session = computed(() => sessions.session);
const check = computed(() => session.value?.checklist.check ?? '');

const preview = shallowRef<WithdrawPreview | null>(null);
const previewError = shallowRef<SuiteError | null>(null);
const posting = shallowRef(false);
const postError = shallowRef<SuiteError | null>(null);
const posted = shallowRef<WithdrawRecord | null>(null);
// Why Withdraw is off (UI clarity, pass 2), the first reason that holds: its tooltip says so.
const postWhy = computed(() => {
  if (posting.value) return t('review.why.posting');
  if (preview.value) return undefined;
  return previewError.value ? t('review.why.noPreview') : t('review.why.previewing');
});
let request = 0;

async function loadPreview(): Promise<void> {
  const mine = ++request;
  try {
    const shown = await sessions.previewWithdraw();
    if (mine === request) preview.value = shown;
  } catch (error) {
    if (mine === request) previewError.value = toSuiteError(error);
  }
}

watch(open, (shown) => {
  if (!shown) return;
  preview.value = null;
  previewError.value = null;
  postError.value = null;
  posted.value = null;
  void loadPreview();
});

async function post(): Promise<void> {
  const shown = preview.value;
  if (!shown) return;
  posting.value = true;
  postError.value = null;
  try {
    posted.value = await sessions.postWithdraw(shown.previewHash);
  } catch (error) {
    postError.value = toSuiteError(error);
  } finally {
    posting.value = false;
  }
}

const url = computed(() => posted.value?.record.url ?? null);
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-xl" data-testid="review.withdraw.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.withdraw.title', { check }) }}</CommonDialogTitle>
        <CommonDialogDescription v-if="session">{{
          ht('review.withdraw.intro', {
            check,
            now: session.currentBaseRef,
            was: session.baseRef,
            sha: sha7(preview?.sha ?? session.headSha),
          })
        }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid min-h-0 gap-3 overflow-y-auto">
        <p v-if="posted" class="text-text text-sm" role="status" data-testid="review.withdraw.result">
          {{ ht('review.withdraw.posted', { check, sha: sha7(preview?.sha ?? '') }) }}
        </p>
        <template v-else>
          <span class="text-text-2 text-xs font-medium">{{ t('review.withdraw.previewLabel') }}</span>
          <RecordText
            v-if="preview"
            :class="PREVIEW_TEXT"
            :record="preview.record"
            data-testid="review.withdraw.preview"
          />
          <div v-else-if="!previewError" class="text-text-3 flex items-center gap-2 py-2 text-xs">
            <CommonSpinner class="size-3.5" />
            {{ t('review.withdraw.previewing') }}
          </div>
        </template>
        <ErrorBlock v-if="previewError" :error="previewError" :title="t('review.withdraw.previewError')" />
        <ErrorBlock v-if="postError" :error="postError" :title="t('review.withdraw.postError')" />
      </div>
      <CommonDialogFooter>
        <CommonButton
          v-if="posted && url"
          variant="outline"
          data-testid="review.withdraw.open"
          @click="store.openLink(url)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ ht('review.withdraw.open') }}
        </CommonButton>
        <CommonButton variant="outline" data-testid="review.withdraw.close" @click="open = false">{{
          posted ? t('review.withdraw.done') : t('review.withdraw.cancel')
        }}</CommonButton>
        <CommonButton
          v-if="!posted"
          :disabled="!preview || posting"
          :title="postWhy"
          data-testid="review.withdraw.post"
          @click="post"
          >{{ t('review.withdraw.post') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
