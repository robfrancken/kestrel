<script setup lang="ts">
import { parsePullText, parseRepoText, repoSlug, toSuiteError, type RepoRef } from '@suite/contracts';
import {
  CommonButton,
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogFooter,
  CommonDialogHeader,
  CommonDialogTitle,
  CommonInput,
  CommonLabel,
} from '@suite/ui-kit';
import { computed, nextTick, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { focusTestId } from '#app/shared/focus';
import { useShell } from '#app/shell/use-shell';
import { repoKey } from '../composables/model';
import { useReviewStore } from '../stores/review';

// Choose repository… (review design §2.1 item 3): one typed as owner/name or a URL, or one the App's installations
// reach (none in token mode). The core checks the text (INVALID_INPUT, data.reason 'notARepository'). A repository the
// account can't read yet (no account for its host, the App not installed, the limit used up) is still chosen: the
// session panel's empty state says why and what to do. A pull request's link, or `owner/name#n`, opens that pull request
// too (hunt 6, design question 3).
const { t } = useI18n();
const shell = useShell();
const store = useReviewStore();

const text = shallowRef('');
const problem = shallowRef<string | null>(null);
const busy = shallowRef(false);
const installed = shallowRef<RepoRef[]>([]);
const truncated = shallowRef(false);
const EXPLAINED = new Set(['ACCOUNT_REQUIRED', 'AUTH_FAILED', 'REMOTE_FORBIDDEN', 'RATE_LIMITED']);

const open = computed({
  get: () => store.chooseOpen,
  set: (value: boolean) => {
    store.chooseOpen = value;
  },
});

watch(open, async (shown) => {
  if (!shown) return;
  text.value = '';
  problem.value = null;
  installed.value = [];
  const account = store.account;
  if (!account || account.auth !== 'app') return;
  try {
    const list = await shell.core.review.repositories.list({ accountId: account.id });
    installed.value = list.items;
    truncated.value = list.truncated;
  } catch {
    // The list is a convenience: typing a repository still works.
  }
});

/** A repository was chosen: its pull requests replace what opened the dialog. */
let chosen = false;

function pick(repo: RepoRef, pull: number | null = null): void {
  chosen = true;
  void (pull === null ? store.chooseRepository(repo) : store.openPullRequest(repo, pull));
  open.value = false;
}

/** The pull request the text names along with its repository, if it does. */
function pullOf(text: string): number | null {
  const parsed = parsePullText(text);
  return parsed?.repository ? parsed.number : null;
}

/**
 * Chosen, the dialog gives focus to the pull requests rather than to what opened it, which they replace; a list still
 * loading takes it as it shows (PullList.vue). The keyboard hunt of 2026-11-18.
 */
function onCloseFocus(event: Event): void {
  if (!chosen) return;
  chosen = false;
  event.preventDefault();
  void nextTick(() => focusTestId('review.pulls.list'));
}

async function submit(): Promise<void> {
  if (text.value.trim() === '' || busy.value) return;
  busy.value = true;
  try {
    const resolved = await shell.core.review.repositories.resolve({ text: text.value.trim() });
    pick(resolved.repository, pullOf(text.value.trim()));
  } catch (error) {
    const e = toSuiteError(error);
    const typed = parseRepoText(text.value.trim());
    if (typed && EXPLAINED.has(e.code)) pick(typed);
    else problem.value = e.code === 'INVALID_INPUT' ? t('review.choose.notARepository') : e.message;
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <CommonDialog v-model:open="open">
    <CommonDialogContent class="sm:max-w-md" data-testid="review.choose" @close-auto-focus="onCloseFocus">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ t('review.choose.title') }}</CommonDialogTitle>
        <CommonDialogDescription>{{ t('review.choose.description') }}</CommonDialogDescription>
      </CommonDialogHeader>
      <form class="grid gap-1.5" @submit.prevent="submit">
        <CommonLabel for="review-choose-text">{{ t('review.choose.label') }}</CommonLabel>
        <CommonInput
          id="review-choose-text"
          v-model="text"
          size="form"
          class="font-mono text-sm"
          spellcheck="false"
          :placeholder="t('review.choose.placeholder')"
          :aria-invalid="problem !== null"
          :aria-describedby="problem ? 'review-choose-problem' : undefined"
          data-testid="review.choose.input"
        />
        <p
          v-if="problem"
          id="review-choose-problem"
          class="text-danger text-xs"
          role="alert"
          data-testid="review.choose.problem"
        >
          {{ problem }}
        </p>
      </form>
      <div v-if="installed.length > 0" class="grid gap-1">
        <p class="text-text-3 text-xs font-medium">{{ t('review.choose.installed') }}</p>
        <ul class="grid max-h-56 gap-0.5 overflow-y-auto">
          <li v-for="repo in installed" :key="repoKey(repo)">
            <CommonButton
              variant="ghost"
              size="xs"
              class="w-full justify-start font-mono"
              :data-testid="`review.choose.item.${repoSlug(repo)}`"
              @click="pick(repo)"
              >{{ repoSlug(repo) }}</CommonButton
            >
          </li>
        </ul>
        <p v-if="truncated" class="text-text-3 text-xs">{{ t('review.choose.truncated') }}</p>
      </div>
      <CommonDialogFooter>
        <CommonButton variant="secondary" data-testid="review.choose.cancel" @click="open = false">{{
          t('review.choose.cancel')
        }}</CommonButton>
        <CommonButton
          :disabled-reason="
            text.trim() === '' ? t('review.why.repository') : busy ? t('review.why.busy') : undefined
          "
          data-testid="review.choose.submit"
          @click="submit"
          >{{ t('review.choose.submit') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
