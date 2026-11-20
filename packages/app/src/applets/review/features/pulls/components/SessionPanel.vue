<script setup lang="ts">
import { BUILT_IN_CHECKLIST, type ChecklistChoice } from '@suite/contracts';
import { ArrowLeft, Check, GitPullRequest, Search } from '@lucide/vue';
import {
  CommonAvatar,
  CommonAvatarFallback,
  CommonBadge,
  CommonButton,
  CommonCard,
  CommonChip,
  CommonDropdownMenuItem,
  CommonIconTile,
  CommonLabel,
  CommonNotice,
  CommonPageHeader,
  CommonProgressRing,
  CommonSkeleton,
  CommonSwitch,
} from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { takeFocusIfLost } from '#app/shared/focus';
import { useShell } from '#app/shell/use-shell';
import { useHostText } from '../composables/nouns';
import {
  baseChanged,
  canWithdraw,
  checklistChoiceOf,
  compareLine,
  headMoved,
  preflightNotice,
  resultCounts,
  resultsLabel,
  sha7,
} from '../composables/model';
import { useEvidenceStore } from '../stores/evidence';
import { useExploreStore } from '../stores/explore';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useImageSiteStore } from '../stores/image-site';
import { useBranchSiteStore } from '../stores/site';
import ChecklistPicker from './ChecklistPicker.vue';
import ChecklistSection from './ChecklistSection.vue';
import EvidenceGallery from './EvidenceGallery.vue';
import ExplorePanel from './ExplorePanel.vue';
import ExploreTimer from './ExploreTimer.vue';
import FindingsSection from './FindingsSection.vue';
import ModePicker from './ModePicker.vue';
import PreflightBanners from './PreflightBanners.vue';
import PreflightCard from './PreflightCard.vue';
import ResultBadges from './ResultBadges.vue';
import ResultsBar from './ResultsBar.vue';
import SessionMore from './SessionMore.vue';
import TargetBar from './TargetBar.vue';
import WindowStrip from './WindowStrip.vue';

// A pull request's page (UI design pass v2, board AirSession; review design §4.1): "← Pull requests", its header (the
// review tile, the title, then the author, the branch and the tested commit as chips and the mode as a badge; Finish
// testing (⌘↵) as the one main button, and a ··· menu for Copy link
// (Phase 2 plan §3.8), Open on GitHub, Export evidence… (§3.4), Start over and Withdraw), at most one notice, then
// either a start card (a session pins the head as the tested commit; it offers the pull request's checkboxes as steps,
// §3.6) or the session: a bar of the results, the checklist in a card, and beside it how far it got (a ring and
// badges), where it's tested and the findings (WP 14.14b). The rest folds under "More", and one footer line
// says what signing off does, with preflight's facts (§3.5) and Change the checklist.
// The notice, most important first: the pull request was retargeted (Update, and Withdraw the check… in the menu while
// the tester's Approve is on the head), new commits came (Phase 2 plan §3.1–§3.2, PR 9: what changed, and Update,
// which keeps the results that still hold; Start over, which asks first, is in the menu), the checklist file is
// invalid, or a preflight warning needs the tester.
// While the session has nowhere to test yet and sites can run the pull request, Run locally (a pick card across the
// page) is the main thing to do and Finish testing waits, quiet; once there's an address, it's the main button again.
// Opening a pull request from the list replaces the list, so the title takes focus as it shows when nothing holds focus
// (the keyboard hunt of 2026-11-18).
const { t, locale } = useI18n();
const shell = useShell();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();
const evidence = useEvidenceStore();
const explore = useExploreStore();
const sites = useBranchSiteStore();
const images = useImageSiteStore();

const session = computed(() => sessions.session);
const title = useTemplateRef<HTMLElement>('title');
watch(
  () => sessions.detail?.number,
  () => void nextTick(() => takeFocusIfLost(title.value)),
  { immediate: true },
);
const moved = computed(() => session.value !== null && headMoved(session.value));
const retargeted = computed(() => session.value !== null && baseChanged(session.value));
const withdrawable = computed(() => session.value !== null && canWithdraw(session.value));
const readOnly = computed(() => session.value?.state === 'superseded');
const plain = computed(() => session.value?.mode === 'product');
/** No address to test at yet, and Run locally can give it one: the page's main action. */
// Run locally or Run image (§3.5) is the page's main action while there's no target.
const runFirst = computed(
  () => session.value?.target.kind === 'none' && !readOnly.value && (sites.canRun() || images.canRun()),
);
/**
 * Where it's tested goes across the page while there's nothing to test at yet or it's a branch site (board AirRunLocal),
 * and beside the checklist once it's an address (board AirSession).
 */
const targetWide = computed(() => session.value?.target.kind !== 'url');

/** The comparison with the session's head, once it is in. */
const compared = computed(() => {
  const found = sessions.comparison;
  return found === null || found.headSha !== session.value?.headSha ? null : compareLine(found);
});
/** The history was rewritten: no result holds, so Update tests every step again (UI clarity audit 2, item 12). */
const rewritten = computed(() => compared.value?.kind === 'rewritten');

/** The head-moved notice's line: from the comparison once it is in, else the head and the tested commit. */
const movedText = computed(() => {
  const shown = session.value;
  if (!shown) return '';
  const line = compared.value;
  if (line === null)
    return t('review.banner.headMoved', { head: sha7(shown.headSha), tested: sha7(shown.testedSha) });
  if (line.kind === 'rewritten')
    return t('review.banner.rewritten', { head: line.head, tested: line.tested });
  const commits = t(
    'review.banner.commits',
    { n: line.commits, tested: line.tested, head: line.head },
    line.commits,
  );
  return `${commits} · ${t('review.banner.retest', { n: line.retest }, line.retest)}`;
});

const updating = shallowRef(false);
// Why Update is off (UI clarity, pass 2): its tooltip says so, and its hint shows while it can be pressed.
const updateWhy = computed(() => (updating.value ? t('review.why.updating') : undefined));

async function update(): Promise<void> {
  updating.value = true;
  try {
    await sessions.updateHead();
  } finally {
    updating.value = false;
  }
}
const problem = computed(() => sessions.checklists?.problem ?? null);
const preflightWarning = computed(() =>
  sessions.preflight ? preflightNotice(sessions.preflight.warnings) : null,
);
/** The page's one notice. */
const notice = computed(() => {
  if (retargeted.value) return 'baseChanged';
  if (moved.value) return 'headMoved';
  if (problem.value) return 'invalidChecklist';
  // Before a session starts, the preflight card says it (board AirPreflight).
  return preflightWarning.value === null || session.value === null ? null : 'preflight';
});

const latest = computed(() => session.value?.submissions.at(-1) ?? null);
/** How far the checklist got. */
const counts = computed(() => resultCounts(session.value?.steps ?? []));
/** The author's initials, for the avatar: the login is the name the host gives. */
const initials = (login: string): string => login.slice(0, 2).toUpperCase();

function choiceLabel(choice: ChecklistChoice): string {
  if (choice.kind === 'file')
    return sessions.checklists?.checklists.find((list) => list.id === choice.id)?.name ?? choice.id;
  if (choice.kind === 'adhoc') return choice.name;
  if (choice.kind === 'explore') return t('review.checklist.exploreChosen', { minutes: choice.minutes });
  return t('review.checklist.builtIn', { name: BUILT_IN_CHECKLIST.name });
}

/** Change the checklist: another one starts the session over with it, after the tester confirms. */
async function changeChecklist(choice: ChecklistChoice): Promise<void> {
  const current = session.value;
  if (!current || JSON.stringify(checklistChoiceOf(current)) === JSON.stringify(choice)) return;
  const confirmed = await shell.dialogs.confirm({
    title: t('review.checklist.switchTitle'),
    message: ht('review.checklist.switchMessage'),
    confirmLabel: t('review.checklist.switchConfirm'),
  });
  if (confirmed) await sessions.startOver(choice);
}

const finish = (): void => store.runCommand('review.finish');
</script>

<template>
  <section
    class="page-panel flex flex-col gap-5 pt-7 pb-12"
    :aria-label="t('review.session.label')"
    data-testid="review.session"
  >
    <div v-if="sessions.detailError" class="grid gap-4">
      <CommonButton
        variant="link"
        size="xs"
        class="text-text-2 h-auto justify-self-start p-0"
        data-testid="review.session.back"
        @click="sessions.close()"
      >
        <ArrowLeft class="size-3.5" aria-hidden="true" />
        {{ ht('review.session.back') }}
      </CommonButton>
      <ErrorBlock :error="sessions.detailError" :title="t('review.error.pull')" />
    </div>
    <div v-else-if="!sessions.detail" class="grid gap-3" data-testid="review.session.loading">
      <CommonSkeleton class="h-4 w-24" />
      <CommonSkeleton class="h-7 w-2/3" />
      <CommonSkeleton class="h-4 w-1/2" />
    </div>
    <EvidenceGallery v-else-if="session && evidence.gallery" :session="session" />
    <template v-else>
      <CommonPageHeader
        :menu-label="
          t('review.session.menuOf', { number: ht('review.pull.number', { n: sessions.detail.number }) })
        "
        class="items-center"
        data-testid="review.session.header"
      >
        <template #lead>
          <CommonIconTile :size="44">
            <Search v-if="session?.explore" aria-hidden="true" />
            <GitPullRequest v-else aria-hidden="true" />
          </CommonIconTile>
        </template>
        <template #breadcrumb>
          <CommonButton
            variant="link"
            size="xs"
            class="text-text-2 h-auto p-0 text-xs"
            data-testid="review.session.back"
            @click="sessions.close()"
          >
            <ArrowLeft class="size-3.5" aria-hidden="true" />
            {{ ht('review.session.back') }}
          </CommonButton>
        </template>
        <template #title>
          <span
            ref="title"
            tabindex="-1"
            class="focus-visible:ring-ring rounded-sm text-[calc(var(--suite-ui-font-size)*22/14)] outline-none focus-visible:ring-2"
            data-testid="review.session.title"
            >{{ ht('review.pull.number', { n: sessions.detail.number }) }} {{ sessions.detail.title }}</span
          >
        </template>
        <template #status>
          <div class="mt-1 flex flex-wrap items-center gap-2" data-testid="review.session.facts">
            <span class="text-text-2 flex items-center gap-1.5 text-xs" data-testid="review.session.author">
              <CommonAvatar class="size-[18px] shrink-0" aria-hidden="true">
                <CommonAvatarFallback class="bg-info text-background text-[8px] font-semibold">{{
                  initials(sessions.detail.author.login)
                }}</CommonAvatarFallback>
              </CommonAvatar>
              <span class="font-mono" translate="no">{{ sessions.detail.author.login }}</span>
            </span>
            <CommonChip
              mono
              translate="no"
              :title="sessions.detail.headRef"
              data-testid="review.session.branch"
              >{{ sessions.detail.headRef }}</CommonChip
            >
            <CommonBadge v-if="sessions.detail.draft" tone="neutral" data-testid="review.session.draft">{{
              t('review.pull.badge.draft')
            }}</CommonBadge>
            <template v-if="session">
              <CommonChip
                v-if="!plain"
                mono
                :title="t('review.session.tested', { sha: sha7(session.testedSha) })"
                data-testid="review.session.tested"
                ><span class="sr-only">{{ t('review.session.testedLabel') }} </span
                >{{ sha7(session.testedSha) }}</CommonChip
              >
              <CommonChip v-if="session.explore" data-testid="review.explore.noteCount">{{
                t('review.explore.noteCount', { n: explore.notes.length }, explore.notes.length)
              }}</CommonChip>
              <CommonBadge v-else tone="info" :dot="false" data-testid="review.session.mode">{{
                t(`review.mode.${session.mode}`)
              }}</CommonBadge>
              <CommonBadge
                v-if="latest"
                :tone="latest.state === 'partial' ? 'neutral' : 'success'"
                data-testid="review.session.signedOff"
                >{{
                  latest.state === 'partial'
                    ? t('review.session.partial', { sha: sha7(latest.sha) })
                    : t('review.session.signedOffOn', {
                        sha: sha7(latest.sha),
                        verdict: t(`review.verdict.${latest.verdict}`),
                      })
                }}</CommonBadge
              >
            </template>
            <span v-else class="text-text-2 text-xs">{{
              t(sessions.detail.fork ? 'review.session.wantsFork' : 'review.session.wants', {
                author: sessions.detail.author.login,
                head: sessions.detail.headRef,
                base: sessions.detail.baseRef,
              })
            }}</span>
          </div>
        </template>
        <template v-if="session" #actions>
          <ExploreTimer v-if="session.explore" :session="session" :read-only="readOnly" />
          <CommonButton
            :variant="runFirst ? 'outline' : 'default'"
            :disabled-reason="readOnly ? t('review.why.superseded') : undefined"
            :data-testid="session.explore ? 'review.explore.wrapUp' : 'review.finish'"
            @click="finish"
          >
            <Check v-if="session.explore" class="size-3.5" aria-hidden="true" />
            {{ session.explore ? t('review.explore.wrapUpOpen') : t('review.finish.open') }}
            <ShortcutHint command-id="review.finish" />
          </CommonButton>
        </template>
        <template #menu>
          <CommonDropdownMenuItem data-testid="review.session.copyLink" @select="sessions.copyLink()">{{
            t('review.session.copyLink')
          }}</CommonDropdownMenuItem>
          <CommonDropdownMenuItem
            data-testid="review.session.openOnGitHub"
            @select="store.openLink(sessions.detail.url)"
            >{{ ht('review.command.openOnGitHub') }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem
            v-if="session"
            data-testid="review.session.evidence"
            @select="evidence.gallery = true"
            >{{ t('review.evidence.page.open.menu') }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem
            v-if="session"
            :disabled="evidence.items.length === 0"
            :title="evidence.items.length === 0 ? t('review.why.noScreenshots') : undefined"
            data-testid="review.evidence.export"
            @select="store.runCommand('review.exportEvidence')"
            >{{ t('review.evidence.export') }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem
            v-if="moved && !retargeted && session"
            data-testid="review.banner.startOver"
            @select="sessions.askStartOver()"
            >{{ t('review.startOver.label', { head: sha7(session.headSha) }) }}</CommonDropdownMenuItem
          >
          <CommonDropdownMenuItem
            v-if="withdrawable && session"
            data-testid="review.banner.withdraw"
            @select="sessions.withdrawOpen = true"
            >{{ t('review.banner.withdraw', { check: session.checklist.check }) }}</CommonDropdownMenuItem
          >
        </template>
      </CommonPageHeader>

      <CommonNotice
        v-if="notice === 'baseChanged' && session"
        tone="needsYou"
        data-testid="review.banner.baseChanged"
      >
        {{ ht('review.banner.baseChanged', { now: session.currentBaseRef, was: session.baseRef }) }}
        <template #action>
          <CommonButton
            size="sm"
            :disabled-reason="updateWhy"
            :title="updateWhy ? undefined : t('review.banner.updateHint')"
            data-testid="review.banner.update"
            @click="update"
            >{{
              updating
                ? t('review.banner.updating')
                : t('review.banner.updateBase', { now: session.currentBaseRef })
            }}</CommonButton
          >
        </template>
      </CommonNotice>
      <CommonNotice
        v-else-if="notice === 'headMoved' && session"
        tone="needsYou"
        data-testid="review.banner.headMoved"
      >
        <span data-testid="review.banner.compare">{{ movedText }}</span>
        <template #action>
          <CommonButton
            size="sm"
            :disabled-reason="updateWhy"
            :title="
              updateWhy
                ? undefined
                : t(rewritten ? 'review.banner.updateRewrittenHint' : 'review.banner.updateHint')
            "
            data-testid="review.banner.update"
            @click="update"
            >{{
              updating
                ? t('review.banner.updating')
                : t(rewritten ? 'review.banner.updateRewritten' : 'review.banner.update', {
                    head: sha7(session.headSha),
                  })
            }}</CommonButton
          >
        </template>
      </CommonNotice>
      <CommonNotice
        v-else-if="notice === 'invalidChecklist' && problem"
        tone="needsYou"
        data-testid="review.banner.invalidChecklist"
      >
        <span class="block">{{ t('review.banner.invalidChecklist', { ref: sessions.detail.baseRef }) }}</span>
        <!-- The core's words first (which checklist and step, and what's wrong), its details after: plain text. -->
        <span class="text-text-2 block text-xs" data-testid="review.banner.invalidChecklist.problem">{{
          problem.line === null
            ? problem.message
            : t('review.banner.invalidLine', { line: problem.line, message: problem.message })
        }}</span>
      </CommonNotice>
      <PreflightBanners
        v-else-if="notice === 'preflight' && sessions.preflight"
        part="notice"
        :pull="sessions.detail"
        :preflight="sessions.preflight"
        :notice="preflightWarning"
      />

      <template v-if="session">
        <ResultsBar
          v-if="!session.explore && counts.total > 0"
          :counts="counts"
          data-testid="review.checklist.bar"
        />
        <TargetBar v-if="targetWide" :session="session" />
        <!-- Explicit minmax(0, 1fr) tracks: an implicit auto track grows to a long address's full width (hunt 6 F8). -->
        <div class="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_360px]">
          <div class="grid min-w-0 grid-cols-1 gap-4">
            <WindowStrip />
            <ExplorePanel v-if="session.explore" :session="session" />
            <ChecklistSection v-else :session="session" />
          </div>
          <div class="grid min-w-0 grid-cols-1 gap-4">
            <CommonCard
              v-if="!session.explore && counts.total > 0"
              class="flex-row items-center gap-3.5 px-4 py-4"
              data-testid="review.session.progressCard"
            >
              <CommonProgressRing
                :value="counts.total - counts.left"
                :max="counts.total"
                :size="52"
                :aria-label="resultsLabel(counts, t, locale)"
              />
              <div class="grid min-w-0 gap-1.5">
                <p class="text-text font-semibold" data-testid="review.checklist.progress">
                  {{
                    t('review.checklist.progress', { done: counts.total - counts.left, total: counts.total })
                  }}
                </p>
                <ResultBadges :counts="counts" prefix="review.session.count" />
              </div>
            </CommonCard>
            <TargetBar v-if="!targetWide" :session="session" />
            <FindingsSection :session="session" />
          </div>
        </div>
      </template>
      <div v-else class="grid gap-4" data-testid="review.session.before">
        <PreflightCard v-if="sessions.preflight" :pull="sessions.detail" :preflight="sessions.preflight" />
        <CommonCard
          v-if="sessions.detail.checkboxes.length > 0"
          class="flex-row items-center gap-3 px-4 py-3.5"
          data-testid="review.session.pullSteps"
        >
          <div class="grid min-w-0 flex-1">
            <span class="text-text text-sm font-semibold">{{ ht('review.checklist.fromPullTitle') }}</span>
            <span class="text-text-3 text-xs">{{
              t(
                'review.checklist.pullCheckboxes',
                { n: sessions.detail.checkboxes.length },
                sessions.detail.checkboxes.length,
              )
            }}</span>
          </div>
          <CommonLabel for="review-pull-steps" class="text-text-2 text-sm font-normal">{{
            t('review.checklist.addAsSteps')
          }}</CommonLabel>
          <CommonSwitch
            id="review-pull-steps"
            :model-value="sessions.pullSteps"
            data-testid="review.checklist.pullSteps"
            @update:model-value="(value: boolean) => (sessions.pullSteps = value)"
          />
        </CommonCard>
        <CommonCard class="justify-items-start gap-4 px-4 py-4" data-testid="review.session.startCard">
          <p class="text-text text-sm">
            {{ t('review.session.startIntro', { sha: sha7(sessions.detail.headSha) }) }}
          </p>
          <ModePicker v-if="sessions.choice.kind !== 'explore'" v-model="sessions.mode" />
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-text-2 text-xs">{{ t('review.checklist.label') }}</span>
            <ChecklistPicker
              :label="choiceLabel(sessions.choice)"
              @choose="(choice) => (sessions.choice = choice)"
            />
          </div>
          <CommonButton data-testid="review.session.start" @click="sessions.start()">{{
            t('review.session.start', { sha: sha7(sessions.detail.headSha) })
          }}</CommonButton>
        </CommonCard>
      </div>

      <SessionMore :pull="sessions.detail" :session="session" :plain="plain" />

      <p class="text-text-3 text-xs" data-testid="review.session.footer">
        {{ ht('review.session.footer') }}
        <PreflightBanners
          v-if="sessions.preflight && session"
          part="footer"
          :pull="sessions.detail"
          :preflight="sessions.preflight"
          :notice="notice === 'preflight' ? preflightWarning : null"
        />
        <template v-if="problem && notice !== 'invalidChecklist'">
          {{ ' ' }}<span>{{ t('review.banner.invalidChecklist', { ref: sessions.detail.baseRef }) }}</span>
        </template>
        <template v-if="session && !session.explore && !readOnly">
          {{ ' '
          }}<ChecklistPicker quiet :label="t('review.session.changeChecklist')" @choose="changeChecklist" />
        </template>
      </p>
    </template>
  </section>
</template>
