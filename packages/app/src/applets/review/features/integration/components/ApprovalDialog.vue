<script setup lang="ts">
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
import { toSuiteError } from '@suite/contracts';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { formatDateTime } from '#app/shared/dates';
import { useShell } from '#app/shell/use-shell';
import { pullText } from '../composables/verb';
import { STATE_TONES, hostLink, sha7 } from '../composables/view';
import { useApprovalStore } from '../stores/approval';

// The approval view (review Phase 2 plan §3.8, REVIEW-15): whether a commit was signed off, as deploy's gate reads it.
// The state, the summary, the pull request with its base and head, the record and the approver. Everything from GitHub
// shows as text; its links open only on the repository's own host. Test this pull request opens the pull request's
// panel (review.testPullRequest). Nothing here writes.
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
const links = computed(() => {
  const host = status.value?.repository?.host;
  return {
    pull: hostLink(status.value?.pull?.url ?? null, host),
    record: hostLink(status.value?.record?.url ?? null, host),
    review: hostLink(status.value?.approvedBy?.url ?? null, host),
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
      description: toSuiteError(error).message,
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
    <CommonDialogContent class="flex max-h-[90vh] flex-col sm:max-w-lg" data-testid="review.approval.dialog">
      <CommonDialogHeader>
        <CommonDialogTitle>{{ asked.title }}</CommonDialogTitle>
        <CommonDialogDescription>{{ asked.description }}</CommonDialogDescription>
      </CommonDialogHeader>
      <div class="grid min-h-0 gap-3 overflow-y-auto text-sm">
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
          <div class="flex flex-col items-start gap-1.5">
            <span data-testid="review.approval.state" :data-state="status.state">
              <StatusPill
                :tone="STATE_TONES[status.state]"
                :label="t(`review.approval.state.${status.state}`)"
              />
            </span>
            <p class="text-text" data-testid="review.approval.summary">{{ status.summary }}</p>
          </div>
          <section
            v-if="status.pull"
            class="border-line grid gap-1 rounded-md border p-3"
            data-testid="review.approval.pull"
          >
            <p class="flex min-w-0 items-center gap-2">
              <span class="truncate font-medium">{{
                t('review.approval.pull', { number: status.pull.number, title: status.pull.title })
              }}</span>
              <span class="text-text-3 shrink-0 text-xs">{{
                t(`review.approval.pullState.${status.pull.state}`)
              }}</span>
            </p>
            <p class="text-text-3 font-mono text-xs">
              {{
                t('review.approval.branches', { base: status.pull.baseRef, head: sha7(status.pull.headSha) })
              }}
            </p>
            <CommonButton
              v-if="links.pull"
              variant="link"
              size="sm"
              class="h-auto justify-self-start p-0"
              data-testid="review.approval.open.pull"
              @click="openLink(links.pull)"
            >
              <ExternalLink class="size-3.5" aria-hidden="true" />
              {{ t('review.approval.open.pull') }}
            </CommonButton>
          </section>
          <section
            v-if="status.record"
            class="border-line grid gap-1 rounded-md border p-3"
            data-testid="review.approval.record"
          >
            <p>
              {{
                t('review.approval.record', {
                  kind: t(`review.approval.kind.${status.record.kind}`),
                  name: status.record.name,
                  conclusion: t(`review.approval.conclusion.${status.record.conclusion}`),
                  sha: sha7(status.record.sha),
                })
              }}
            </p>
            <p class="text-text-3 text-xs">{{ recordWhen }}</p>
            <CommonButton
              v-if="links.record"
              variant="link"
              size="sm"
              class="h-auto justify-self-start p-0"
              data-testid="review.approval.open.record"
              @click="openLink(links.record)"
            >
              <ExternalLink class="size-3.5" aria-hidden="true" />
              {{ t('review.approval.open.record') }}
            </CommonButton>
          </section>
          <section
            v-if="status.approvedBy"
            class="border-line grid gap-1 rounded-md border p-3"
            data-testid="review.approval.approver"
          >
            <p>{{ t('review.approval.approver', { login: status.approvedBy.login }) }}</p>
            <p class="text-text-3 text-xs">{{ formatDateTime(status.approvedBy.at) }}</p>
            <CommonButton
              v-if="links.review"
              variant="link"
              size="sm"
              class="h-auto justify-self-start p-0"
              data-testid="review.approval.open.review"
              @click="openLink(links.review)"
            >
              <ExternalLink class="size-3.5" aria-hidden="true" />
              {{ t('review.approval.open.review') }}
            </CommonButton>
          </section>
        </template>
      </div>
      <CommonDialogFooter>
        <CommonButton variant="outline" data-testid="review.approval.close" @click="open = false">{{
          t('review.approval.close')
        }}</CommonButton>
        <CommonButton
          v-if="status?.pull && status.repository"
          data-testid="review.approval.test"
          @click="testPull"
          >{{ t('review.approval.test') }}</CommonButton
        >
      </CommonDialogFooter>
    </CommonDialogContent>
  </CommonDialog>
</template>
