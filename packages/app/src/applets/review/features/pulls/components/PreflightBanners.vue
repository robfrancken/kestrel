<script setup lang="ts">
import { repoSlug, type PreflightWarning, type PullDetail, type PullPreflight } from '@suite/contracts';
import { ExternalLink, ShieldCheck } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { useReviewStore } from '../stores/review';
import RulesDialog from './RulesDialog.vue';

// Preflight's warnings (review Phase 2 plan §3.5, REVIEW-13): one banner each, read when the pull request opens, never
// blocking. Under a rules warning, an admin also gets the recommended branch rules; Install on GitHub shows once the
// App's install link exists; a GitLab project that keeps approvals after new commits links to its merge request
// settings (review Phase 3 plan §3.3.5). Names come from the repository and its rules and are shown as text.
const props = defineProps<{ pull: PullDetail; preflight: PullPreflight }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

/** The warnings that the recommended rules answer. */
const RULES_WARNINGS: readonly PreflightWarning[] = [
  'advisoryOnly',
  'reviewsNotRequired',
  'statusNotAccepted',
  'checkNameDiffers',
];

const params = computed(() => ({
  repository: repoSlug(props.pull.repository),
  branch: props.preflight.branch.name,
  check: props.preflight.check,
  required: (props.preflight.branch.requiredChecks ?? []).map((c) => c.context).join(', '),
}));
const rulesShown = computed(
  () =>
    props.preflight.recommendedRuleset !== null &&
    props.preflight.warnings.some((warning) => RULES_WARNINGS.includes(warning)),
);
const rulesOpen = shallowRef(false);
</script>

<template>
  <div v-if="preflight.warnings.length > 0" class="grid gap-1.5">
    <div class="grid gap-1.5" role="group" :aria-label="t('review.preflight.label')">
      <div
        v-for="warning in preflight.warnings"
        :key="warning"
        class="bg-warning-soft text-text flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
        role="status"
        :data-testid="`review.preflight.${warning}`"
      >
        <span class="min-w-0 flex-1">{{ ht(`review.preflight.warning.${warning}`, params) }}</span>
        <CommonButton
          v-if="warning === 'appNotInstalled' && preflight.installUrl"
          variant="outline"
          size="xs"
          data-testid="review.preflight.install"
          @click="store.openLink(preflight.installUrl)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ t('review.preflight.install') }}
        </CommonButton>
        <CommonButton
          v-if="warning === 'approvalsKept' && preflight.branch.rulesUrl"
          variant="outline"
          size="xs"
          data-testid="review.preflight.openSettings"
          @click="store.openLink(preflight.branch.rulesUrl)"
        >
          <ExternalLink class="size-3.5" aria-hidden="true" />
          {{ ht('review.preflight.openSettings') }}
        </CommonButton>
      </div>
    </div>
    <div v-if="rulesShown" class="flex items-center justify-end gap-2">
      <span class="text-text-3 text-xs">{{ t('review.preflight.rulesHint') }}</span>
      <CommonButton
        variant="outline"
        size="xs"
        data-testid="review.preflight.rules"
        @click="rulesOpen = true"
      >
        <ShieldCheck class="size-3.5" aria-hidden="true" />
        {{ t('review.preflight.rules') }}
      </CommonButton>
    </div>
  </div>
  <RulesDialog v-model:open="rulesOpen" :preflight="preflight" />
</template>
