<script setup lang="ts">
import { repoSlug, type PreflightWarning, type PullDetail, type PullPreflight } from '@suite/contracts';
import { Check, ExternalLink, ShieldAlert, ShieldCheck, TriangleAlert } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonCard, CommonChip, CommonIconTile } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { preflightNotice } from '../composables/model';
import { useHostText } from '../composables/nouns';
import { useReviewStore } from '../stores/review';
import RulesDialog from './RulesDialog.vue';

// Preflight before a session starts (review Phase 2 plan §3.5, REVIEW-13; UI design pass v2, board AirPreflight),
// never blocking: a hero saying whether the sign-off will count (green, with where it's recorded, the base branch and
// Branch rules; amber when a warning says it won't, with the recommended rules for an admin, or that it will be a record
// only, so the hero never contradicts the warnings under it: hunt 6 F3), then "Before you start":
// each fact with a tick, and each warning with its tile, its sentence and its one fix (Install on GitHub, the host's
// settings). The warning that most needs the tester comes first. Names come from the repository and its rules and are
// shown as text.
const props = defineProps<{ pull: PullDetail; preflight: PullPreflight }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();

/** The warnings that the recommended rules answer, and those about the check itself. */
const RULES_WARNINGS: readonly PreflightWarning[] = [
  'advisoryOnly',
  'reviewsNotRequired',
  'statusNotAccepted',
  'checkNameDiffers',
];
const CHECK_WARNINGS: readonly PreflightWarning[] = ['advisoryOnly', 'statusNotAccepted', 'checkNameDiffers'];
/** The warnings that leave a sign-off a record only: no check is required, or only Comment is offered. */
const RECORD_ONLY_WARNINGS: readonly PreflightWarning[] = ['advisoryOnly', 'ownPullRequest'];
/** The warnings that leave an approval nothing to count toward: you can't approve, or no review is required. */
const NO_APPROVAL_WARNINGS: readonly PreflightWarning[] = [
  'noWriteAccess',
  'ownPullRequest',
  'reviewsNotRequired',
];

const params = computed(() => ({
  repository: repoSlug(props.pull.repository),
  branch: props.preflight.branch.name,
  check: props.preflight.check,
  required: (props.preflight.branch.requiredChecks ?? []).map((c) => c.context).join(', '),
}));
const lead = computed(() => preflightNotice(props.preflight.warnings));
const has = (warning: PreflightWarning): boolean => props.preflight.warnings.includes(warning);
const hero = computed((): 'counts' | 'recordOnly' | 'wontCount' => {
  if (lead.value !== null) return 'wontCount';
  return RECORD_ONLY_WARNINGS.some(has) ? 'recordOnly' : 'counts';
});
const counts = computed(() => hero.value === 'counts');
/** The warnings, the one that most needs the tester first. */
const warnings = computed(() =>
  lead.value === null
    ? props.preflight.warnings
    : [lead.value, ...props.preflight.warnings.filter((warning) => warning !== lead.value)],
);
/** What holds, as ticks: you didn't open it, you can push so your approval counts, the check is required. */
const facts = computed(() => [
  ...(has('ownPullRequest') ? [] : [{ key: 'notMine', chip: null }]),
  ...(props.preflight.canPush === true && !NO_APPROVAL_WARNINGS.some(has)
    ? [{ key: 'canPush', chip: null }]
    : []),
  ...(CHECK_WARNINGS.some(has) ? [] : [{ key: 'checkRequired', chip: props.preflight.check }]),
]);
const rulesShown = computed(
  () =>
    props.preflight.recommendedRuleset !== null &&
    props.preflight.warnings.some((w) => RULES_WARNINGS.includes(w)),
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
  <div class="grid gap-4" data-testid="review.preflight.card">
    <div
      class="flex flex-wrap items-center gap-3.5 rounded-[14px] px-4 py-3.5"
      :class="
        counts
          ? 'bg-success-soft shadow-[0_0_0_1px_color-mix(in_srgb,var(--success)_25%,transparent)]'
          : 'bg-warning-soft shadow-[0_0_0_1px_color-mix(in_srgb,var(--warning)_25%,transparent)]'
      "
      data-testid="review.preflight.hero"
    >
      <CommonIconTile :size="44" :tone="counts ? 'success' : 'warning'">
        <ShieldCheck v-if="counts" aria-hidden="true" />
        <ShieldAlert v-else aria-hidden="true" />
      </CommonIconTile>
      <div class="grid min-w-0 flex-1 gap-1.5">
        <span class="text-text font-semibold">{{ t(`review.preflight.hero.${hero}`) }}</span>
        <span class="flex flex-wrap items-center gap-2">
          <CommonBadge :tone="counts ? 'success' : 'warning'">{{
            ht('review.preflight.hero.recorded')
          }}</CommonBadge>
          <CommonChip mono translate="no">{{ preflight.branch.name }}</CommonChip>
        </span>
      </div>
      <CommonButton
        v-if="rulesShown"
        variant="outline"
        size="sm"
        data-testid="review.preflight.rules"
        @click="rulesOpen = true"
        >{{ t('review.preflight.rules') }}</CommonButton
      >
      <CommonButton
        v-else-if="preflight.branch.rulesUrl"
        variant="ghost"
        size="sm"
        data-testid="review.preflight.branchRules"
        @click="store.openLink(preflight.branch.rulesUrl)"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />
        {{ t('review.preflight.hero.branchRules') }}
      </CommonButton>
    </div>

    <CommonCard class="gap-1 px-2 py-3" data-testid="review.preflight.list">
      <h3 class="text-text px-2.5 pt-0.5 pb-1.5 text-sm font-semibold">
        {{ t('review.preflight.before')
        }}<span class="text-text-3 ml-1.5 font-normal">{{ facts.length + warnings.length }}</span>
      </h3>
      <ul class="grid">
        <li
          v-for="fact in facts"
          :key="fact.key"
          class="flex items-start gap-3 rounded-[10px] px-2.5 py-2"
          :data-testid="`review.preflight.ok.${fact.key}`"
        >
          <CommonIconTile :size="30" tone="success"><Check aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 gap-1 pt-1">
            <span class="text-text text-sm font-medium">{{
              ht(`review.preflight.ok.${fact.key}`, params)
            }}</span>
            <CommonChip v-if="fact.chip" mono class="justify-self-start" translate="no">{{
              fact.chip
            }}</CommonChip>
          </span>
        </li>
        <li
          v-for="warning in warnings"
          :key="warning"
          class="flex items-start gap-3 rounded-[10px] px-2.5 py-2"
        >
          <CommonIconTile :size="30" tone="warning"><TriangleAlert aria-hidden="true" /></CommonIconTile>
          <span
            class="grid min-w-0 justify-items-start gap-1.5 pt-1"
            :data-testid="`review.preflight.${warning}`"
            ><span class="text-text text-sm font-medium">{{
              ht(`review.preflight.warning.${warning}`, params)
            }}</span>
            <CommonButton
              v-if="actionOf(warning)"
              variant="outline"
              size="sm"
              :data-testid="actionOf(warning)?.testid"
              @click="store.openLink(actionOf(warning)?.url ?? '')"
            >
              <ExternalLink class="size-3.5" aria-hidden="true" />
              {{ actionOf(warning)?.label }}
            </CommonButton></span
          >
        </li>
      </ul>
    </CommonCard>
    <RulesDialog v-if="rulesShown" v-model:open="rulesOpen" :preflight="preflight" />
  </div>
</template>
