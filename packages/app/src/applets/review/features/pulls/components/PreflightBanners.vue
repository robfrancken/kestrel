<script setup lang="ts">
import { repoSlug, type PreflightWarning, type PullDetail, type PullPreflight } from '@suite/contracts';
import { CommonButton, CommonNotice } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { useReviewStore } from '../stores/review';
import RulesDialog from './RulesDialog.vue';

// Preflight's warnings (review Phase 2 plan §3.5, REVIEW-13), read when the pull request opens, never blocking. UI
// design pass (board AirSession): the `notice` part is the page's one notice, for the warning that most needs the
// tester (`notice`, from preflightNotice); the `footer` part says every other warning as a sentence in the page's footer
// line. Under a rules warning, an admin also gets the recommended branch rules; Install on GitHub shows once the App's
// install link exists; a GitLab project that keeps approvals after new commits links to its merge request settings
// (review Phase 3 plan §3.3.5). Names come from the repository and its rules and are shown as text.
const props = defineProps<{
  pull: PullDetail;
  preflight: PullPreflight;
  part: 'notice' | 'footer';
  notice: PreflightWarning | null;
}>();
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
const facts = computed(() => props.preflight.warnings.filter((warning) => warning !== props.notice));
const rulesShown = computed(
  () =>
    props.preflight.recommendedRuleset !== null &&
    props.preflight.warnings.some((warning) => RULES_WARNINGS.includes(warning)),
);
const rulesOpen = shallowRef(false);

/** A warning's one button, or null. */
function actionOf(warning: PreflightWarning): { label: string; testid: string; url: string } | null {
  const { installUrl } = props.preflight;
  const { rulesUrl } = props.preflight.branch;
  if (warning === 'appNotInstalled' && installUrl)
    return { label: t('review.preflight.install'), testid: 'review.preflight.install', url: installUrl };
  if (warning === 'approvalsKept' && rulesUrl)
    return {
      label: ht('review.preflight.openSettings'),
      testid: 'review.preflight.openSettings',
      url: rulesUrl,
    };
  return null;
}
</script>

<template>
  <CommonNotice
    v-if="part === 'notice' && notice"
    tone="needsYou"
    :data-testid="`review.preflight.${notice}`"
  >
    {{ ht(`review.preflight.warning.${notice}`, params) }}
    <template v-if="actionOf(notice)" #action>
      <CommonButton
        variant="outline"
        size="sm"
        :data-testid="actionOf(notice)?.testid"
        @click="store.openLink(actionOf(notice)?.url ?? '')"
        >{{ actionOf(notice)?.label }}</CommonButton
      >
    </template>
  </CommonNotice>
  <template v-else-if="part === 'footer'">
    <template v-for="warning in facts" :key="warning">
      {{ ' '
      }}<span :data-testid="`review.preflight.${warning}`"
        >{{ ht(`review.preflight.warning.${warning}`, params) }}
        <CommonButton
          v-if="actionOf(warning)"
          variant="link"
          size="xs"
          class="text-text-2 h-auto p-0 text-xs underline"
          :data-testid="actionOf(warning)?.testid"
          @click="store.openLink(actionOf(warning)?.url ?? '')"
          >{{ actionOf(warning)?.label }}</CommonButton
        ></span
      >
    </template>
    <template v-if="rulesShown">
      {{ ' ' }}<span>{{ t('review.preflight.rulesHint') }}</span
      >{{ ' '
      }}<CommonButton
        variant="link"
        size="xs"
        class="text-text-2 h-auto p-0 text-xs underline"
        data-testid="review.preflight.rules"
        @click="rulesOpen = true"
        >{{ t('review.preflight.rules') }}</CommonButton
      >
      <RulesDialog v-model:open="rulesOpen" :preflight="preflight" />
    </template>
  </template>
</template>
