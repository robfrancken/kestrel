<script setup lang="ts">
import type { ReviewSession } from '@suite/contracts';
import {
  Check,
  Copy,
  Database,
  DatabaseBackup,
  ExternalLink,
  GitBranch,
  RefreshCw,
  RotateCcw,
} from '@lucide/vue';
import { CommonBadge, CommonButton, CommonChip, CommonIconTile, CommonSpinner } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { useHostText } from '../composables/nouns';
import { sha7, targetAction } from '../composables/model';
import { CREATE_STEPS, servedCommit, stepKind } from '../composables/site';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useBranchSiteStore } from '../stores/site';

// The target card's branch site (review design §3.4, §4.1; WP 14.7; UI design pass v2, board AirRunLocal): until the
// user presses Run in sites' dialog, a line saying so; while sites sets the branch up, "Setting up <branch>" with a bar
// (done green, the step being run blue) and a dot per step (a tick done, a ring for the one running, grey to come), the
// step in words for screen readers; a failed step's name with
// Open in {applet.sites}, where its log is; once it serves, the URL with Open site. When the site serves another
// commit than the tested one, Start over at the pull request's head (it asks first; the site goes on serving its
// commit, which the helper says when that isn't the head), or (Phase 2 plan §3.4 item 4) Update the branch site to the
// tested one.
// Once the site is there: Reset database… and Open database, each while its applet's command exists.
const props = defineProps<{ session: ReviewSession; branch: string; readOnly: boolean }>();
const emit = defineEmits<{ change: [] }>();
const { t } = useI18n();
const ht = useHostText();
const store = useReviewStore();
const sites = useBranchSiteStore();
const sessions = useSessionStore();

const view = computed(() => sites.view);
const url = computed(() => (view.value.kind === 'serving' ? view.value.url : null));
const served = computed(() => servedCommit(props.session, sites.site, view.value));

/** Open site: what main opens (a loopback site over http with its port, or https); Copy for any other address. */
function openOrCopy(): void {
  const shown = url.value;
  if (shown === null) return;
  if (targetAction(shown) === 'open') void store.openLink(shown);
  else void store.copy(shown);
}

/** The create steps as dots: done before the running one, then it, then the rest. */
const dots = computed(() => {
  const shown = view.value;
  if (shown.kind !== 'running') return [];
  const at = CREATE_STEPS.indexOf(stepKind(shown.step));
  return CREATE_STEPS.map((step, index) => ({
    step,
    state: at < 0 ? 'todo' : index < at ? 'done' : index === at ? 'now' : 'todo',
  }));
});
const stepLabel = (step: string): string => {
  const kind = stepKind(step);
  return CREATE_STEPS.includes(kind)
    ? ht(`review.target.step.${kind}`)
    : t('review.target.step.other', { step });
};
</script>

<template>
  <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2" data-testid="review.target.site">
    <template v-if="view.kind === 'waiting'">
      <span class="text-text-2 min-w-0 flex-1 text-xs" data-testid="review.target.waiting">{{
        t('review.target.waiting', { branch })
      }}</span>
      <CommonButton
        v-if="!readOnly && sites.canRun()"
        variant="outline"
        size="xs"
        data-testid="review.target.runLocally"
        @click="sites.runLocally()"
        >{{ t('review.target.runLocally') }}</CommonButton
      >
    </template>
    <div v-else-if="view.kind === 'running'" class="grid w-full gap-3">
      <div class="flex items-center gap-3">
        <CommonIconTile applet="sites" :size="36"><GitBranch aria-hidden="true" /></CommonIconTile>
        <div class="grid min-w-0 flex-1 gap-2">
          <span class="text-text truncate text-sm font-semibold">{{
            t('review.target.settingUp', { branch })
          }}</span>
          <div
            class="bg-neutral-soft flex h-1.5 overflow-hidden rounded-full"
            role="progressbar"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="view.percent"
            :aria-label="t('review.target.progress', { branch })"
            data-testid="review.target.progress"
          >
            <span class="bg-success h-full" :style="{ width: `${view.percent}%` }" />
            <span
              v-if="view.percent < 100"
              class="bg-info h-full"
              :style="{ width: `${Math.max(4, Math.round(100 / CREATE_STEPS.length))}%` }"
            />
          </div>
        </div>
      </div>
      <span class="sr-only" role="status" data-testid="review.target.step">{{
        t('review.target.running', { step: stepLabel(view.step) })
      }}</span>
      <ol class="flex flex-wrap items-center gap-x-4 gap-y-2" aria-hidden="true">
        <li v-for="dot in dots" :key="dot.step" class="flex items-center gap-1.5 text-xs">
          <span
            v-if="dot.state === 'done'"
            class="bg-success-soft text-success grid size-[18px] place-items-center rounded-full"
            ><Check class="size-3" stroke-width="2.5"
          /></span>
          <CommonSpinner v-else-if="dot.state === 'now'" class="text-info size-[18px]" />
          <span v-else class="border-line-strong size-[18px] rounded-full border-2" />
          <span
            :class="
              dot.state === 'now'
                ? 'text-text font-medium'
                : dot.state === 'done'
                  ? 'text-text-2'
                  : 'text-text-3'
            "
            >{{ t(`review.target.short.${dot.step}`) }}</span
          >
        </li>
      </ol>
    </div>
    <span
      v-else-if="view.kind === 'failed' || view.kind === 'cancelled'"
      class="text-danger grid min-w-0 flex-1 gap-0.5 text-xs"
      role="alert"
      data-testid="review.target.failed"
    >
      <span>{{ t(`review.target.${view.kind}`, { step: stepLabel(view.step) }) }}</span>
      <span v-if="view.kind === 'failed' && view.detail" class="text-text-2 break-words">{{
        view.detail
      }}</span>
    </span>
    <div v-else-if="url !== null" class="flex w-full min-w-0 flex-wrap items-center gap-3">
      <CommonIconTile tone="success" :size="36"><Check aria-hidden="true" /></CommonIconTile>
      <div class="grid min-w-0 flex-1 gap-1">
        <span class="flex min-w-0 items-center gap-2">
          <span class="text-text truncate text-sm font-semibold" translate="no">{{ branch }}</span>
          <CommonBadge tone="success" data-testid="review.target.serving">{{
            t('review.target.serving')
          }}</CommonBadge>
        </span>
        <CommonChip mono class="justify-self-start" :title="url" data-testid="review.target.value"
          ><span class="truncate">{{ url }}</span></CommonChip
        >
      </div>
      <CommonButton
        v-if="targetAction(url) === 'open'"
        data-testid="review.target.openSite"
        @click="openOrCopy"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />
        {{ t('review.target.openSite') }}
      </CommonButton>
      <CommonButton v-else variant="outline" data-testid="review.target.copy" @click="openOrCopy">
        <Copy class="size-3.5" aria-hidden="true" />
        {{ t('review.target.copy') }}
      </CommonButton>
    </div>
    <span
      v-else-if="view.kind === 'idle'"
      class="text-text-2 min-w-0 flex-1 text-xs"
      data-testid="review.target.idle"
      >{{ t('review.target.idle', { branch, state: t(`review.target.siteState.${view.state}`) }) }}</span
    >
    <CommonButton
      v-if="sites.site"
      variant="ghost"
      size="sm"
      data-testid="review.target.openInSites"
      @click="sites.openInSites()"
      >{{ t('review.target.openInSites') }}</CommonButton
    >
    <CommonButton
      v-if="!readOnly && sites.canReset() && view.kind !== 'running'"
      variant="ghost"
      size="sm"
      data-testid="review.target.reset"
      @click="sites.resetDatabase()"
    >
      <DatabaseBackup class="size-3.5" aria-hidden="true" />
      {{ t('review.target.reset') }}
    </CommonButton>
    <CommonButton
      v-if="sites.canOpenDatabase() && view.kind !== 'running'"
      variant="outline"
      size="sm"
      data-testid="review.target.openDatabase"
      @click="sites.openDatabase()"
    >
      <Database class="size-3.5" aria-hidden="true" />
      {{ t('review.target.openDatabase') }}
    </CommonButton>
    <CommonButton
      v-if="!readOnly && view.kind !== 'running'"
      variant="ghost"
      size="sm"
      data-testid="review.target.change"
      @click="emit('change')"
      >{{ t('review.target.change') }}</CommonButton
    >
    <div
      v-if="served"
      class="bg-warning-soft text-text flex w-full flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-2 py-1 text-xs"
      role="status"
      data-testid="review.target.served"
    >
      <span class="min-w-0 flex-1">{{
        t('review.target.served', { served: sha7(served), tested: sha7(session.testedSha) })
      }}</span>
      <CommonButton
        v-if="!readOnly && sites.canRun()"
        variant="outline"
        size="xs"
        data-testid="review.target.updateSite"
        @click="sites.runLocally()"
      >
        <RefreshCw class="size-3.5" aria-hidden="true" />
        {{ t('review.target.updateSite') }}
      </CommonButton>
      <CommonButton
        v-if="!readOnly"
        variant="outline"
        size="xs"
        data-testid="review.target.startOver"
        @click="sessions.askStartOver()"
      >
        <RotateCcw class="size-3.5" aria-hidden="true" />
        {{ t('review.startOver.label', { head: sha7(session.headSha) }) }}
      </CommonButton>
      <span
        v-if="!readOnly && served !== session.headSha"
        class="text-text-2 w-full"
        data-testid="review.target.startOver.keeps"
        >{{ t('review.target.keepsServing', { served: sha7(served) }) }}</span
      >
    </div>
  </div>
</template>
