<script setup lang="ts">
import { BUILT_IN_CHECKLIST, type ChecklistChoice, type ReviewRole } from '@suite/contracts';
import { Ellipsis, FolderDown, Send } from '@lucide/vue';
import {
  CommonButton,
  CommonCheckbox,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
  CommonLabel,
  CommonSkeleton,
} from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import ErrorBlock from '#app/shared/components/ErrorBlock.vue';
import { useShell } from '#app/shell/use-shell';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import StatusPill from '#app/shared/components/StatusPill.vue';
import { useHostText } from '../composables/nouns';
import { baseChanged, canWithdraw, compareLine, emptyState, headMoved, sha7 } from '../composables/model';
import { useEvidenceStore } from '../stores/evidence';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import ChecklistPicker from './ChecklistPicker.vue';
import ChecklistSection from './ChecklistSection.vue';
import EmptyView from './EmptyView.vue';
import ExplorePanel from './ExplorePanel.vue';
import FindingsSection from './FindingsSection.vue';
import ModePicker from './ModePicker.vue';
import PreflightBanners from './PreflightBanners.vue';
import SessionHeader from './SessionHeader.vue';
import TargetBar from './TargetBar.vue';
import WindowStrip from './WindowStrip.vue';

// The session panel (review design §4.1): the open pull request's header, the banners (head moved, invalid checklist
// file), then either a start card (a session pins the head as the tested commit) or the session's target bar and
// checklist, with Finish… (⌘↵) as the toolbar's one primary button and its menu (Export evidence…, Phase 2 plan §3.4).
// Without a pull request open it shows §4.2's empty states. Review Phase 2 plan §3.1–§3.2 (PR 9): the head-moved banner
// says what changed and offers Update (which keeps the results that still hold) and Start over (which asks first);
// after a retarget, a banner says so, with Update and, when the tester's Approve is on the head, Withdraw the check….
// Phase 2 plan §3.5–§3.6: preflight's warnings come first, and the start card offers the pull request's checkboxes as
// steps. WP 14.14b: the session's findings come after its checklist.
const { t } = useI18n();
const shell = useShell();
const ht = useHostText();
const store = useReviewStore();
const sessions = useSessionStore();
const evidence = useEvidenceStore();

const empty = computed(() =>
  emptyState({
    signedIn: store.signedIn,
    repository: store.repository,
    pullsError: store.pullsError,
    pullCount: store.pulls.length,
    selected: store.selected,
  }),
);
const session = computed(() => sessions.session);
const moved = computed(() => session.value !== null && headMoved(session.value));
const retargeted = computed(() => session.value !== null && baseChanged(session.value));
const withdrawable = computed(() => session.value !== null && canWithdraw(session.value));

/** The comparison with the session's head, once it is in. */
const compared = computed(() => {
  const found = sessions.comparison;
  return found === null || found.headSha !== session.value?.headSha ? null : compareLine(found);
});
/** The history was rewritten: no result holds, so Update tests every step again (UI clarity audit 2, item 12). */
const rewritten = computed(() => compared.value?.kind === 'rewritten');

/** The head-moved banner's line: from the comparison once it is in, else the head and the tested commit. */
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
const latest = computed(() => session.value?.submissions.at(-1) ?? null);

function choiceLabel(choice: ChecklistChoice): string {
  if (choice.kind === 'file')
    return sessions.checklists?.checklists.find((list) => list.id === choice.id)?.name ?? choice.id;
  if (choice.kind === 'adhoc') return choice.name;
  if (choice.kind === 'explore') return t('review.checklist.exploreChosen', { minutes: choice.minutes });
  return t('review.checklist.builtIn', { name: BUILT_IN_CHECKLIST.name });
}

/** Phase 3 plan §3.2.3: another mode means Start over, after the tester confirms. */
async function switchMode(mode: ReviewRole): Promise<void> {
  const confirmed = await shell.dialogs.confirm({
    title: t('review.mode.switchTitle', { mode: t(`review.mode.${mode}`) }),
    message: t('review.mode.switchMessage'),
    confirmLabel: t('review.mode.switchConfirm'),
  });
  if (confirmed) await sessions.startOver(undefined, mode);
}
const plain = computed(() => session.value?.mode === 'product');

const VERDICT_TONES = { approve: 'success', requestChanges: 'danger', comment: 'neutral' } as const;

const finish = (): void => store.runCommand('review.finish');
</script>

<template>
  <section
    class="flex h-full min-h-0 flex-col"
    :aria-label="t('review.session.label')"
    data-testid="review.session"
  >
    <EmptyView v-if="empty !== null" :state="empty" />
    <div v-else-if="sessions.detailError" class="p-4">
      <ErrorBlock :error="sessions.detailError" :title="t('review.error.pull')" />
    </div>
    <div v-else-if="!sessions.detail" class="grid gap-2 p-4" data-testid="review.session.loading">
      <CommonSkeleton class="h-5 w-2/3" />
      <CommonSkeleton class="h-4 w-1/2" />
    </div>
    <template v-else>
      <SessionHeader :pull="sessions.detail" :plain="plain" />
      <div class="grid min-h-0 flex-1 content-start gap-3 overflow-auto px-4 py-3">
        <PreflightBanners v-if="sessions.preflight" :pull="sessions.detail" :preflight="sessions.preflight" />
        <div
          v-if="retargeted && session"
          class="bg-warning-soft text-text flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
          role="status"
          data-testid="review.banner.baseChanged"
        >
          <span class="min-w-0 flex-1">{{
            ht('review.banner.baseChanged', { now: session.currentBaseRef, was: session.baseRef })
          }}</span>
          <CommonButton
            size="xs"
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
          <CommonButton
            v-if="withdrawable"
            variant="outline"
            size="xs"
            data-testid="review.banner.withdraw"
            @click="sessions.withdrawOpen = true"
            >{{ t('review.banner.withdraw', { check: session.checklist.check }) }}</CommonButton
          >
        </div>
        <div
          v-else-if="moved && session"
          class="bg-warning-soft text-text flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
          role="status"
          data-testid="review.banner.headMoved"
        >
          <span class="min-w-0 flex-1" data-testid="review.banner.compare">{{ movedText }}</span>
          <CommonButton
            size="xs"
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
          <CommonButton
            variant="outline"
            size="xs"
            data-testid="review.banner.startOver"
            @click="sessions.askStartOver()"
            >{{ t('review.startOver.label', { head: sha7(session.headSha) }) }}</CommonButton
          >
        </div>
        <div
          v-if="problem"
          class="bg-warning-soft text-text grid gap-0.5 rounded-[var(--suite-radius-card)] px-3 py-2 text-xs"
          role="status"
          data-testid="review.banner.invalidChecklist"
        >
          <span>{{ t('review.banner.invalidChecklist', { ref: sessions.detail.baseRef }) }}</span>
          <span class="text-text-2 font-mono">{{
            problem.line === null
              ? problem.message
              : t('review.banner.invalidLine', { line: problem.line, message: problem.message })
          }}</span>
        </div>
        <template v-if="session">
          <div
            v-if="latest"
            class="text-text-2 flex flex-wrap items-center gap-2 text-xs"
            data-testid="review.session.signedOff"
          >
            <StatusPill
              :tone="latest.state === 'partial' ? 'warning' : VERDICT_TONES[latest.verdict]"
              :label="
                latest.state === 'partial'
                  ? t('review.session.partial')
                  : t(`review.verdict.${latest.verdict}`)
              "
            />
            <span>{{ t('review.session.signedOffOn', { sha: sha7(latest.sha) }) }}</span>
          </div>
          <ModePicker
            v-if="!session.explore"
            :model-value="session.mode"
            :disabled="session.state === 'superseded'"
            @update:model-value="switchMode"
          />
          <TargetBar :session="session" />
          <WindowStrip />
          <ExplorePanel v-if="session.explore" :session="session" />
          <ChecklistSection v-else :session="session" />
          <FindingsSection :session="session" />
        </template>
        <div
          v-else
          class="border-line grid justify-items-start gap-3 rounded-[var(--suite-radius-card)] border p-4"
          data-testid="review.session.startCard"
        >
          <p class="text-text text-sm">
            {{ t('review.session.startIntro', { sha: sha7(sessions.detail.headSha) }) }}
          </p>
          <ModePicker v-if="sessions.choice.kind !== 'explore'" v-model="sessions.mode" />
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-text-2 text-xs">{{ t('review.checklist.heading') }}</span>
            <ChecklistPicker
              :label="choiceLabel(sessions.choice)"
              @choose="(choice) => (sessions.choice = choice)"
            />
          </div>
          <div v-if="sessions.detail.checkboxes.length > 0" class="grid gap-1">
            <div class="flex items-center gap-2">
              <CommonCheckbox
                id="review-pull-steps"
                :model-value="sessions.pullSteps"
                data-testid="review.checklist.pullSteps"
                @update:model-value="(value) => (sessions.pullSteps = value === true)"
              />
              <CommonLabel for="review-pull-steps" class="text-text text-xs font-normal">{{
                t(
                  'review.checklist.pullSteps',
                  { n: sessions.detail.checkboxes.length },
                  sessions.detail.checkboxes.length,
                )
              }}</CommonLabel>
            </div>
            <ul class="text-text-2 grid list-disc gap-0.5 pl-10 text-xs">
              <li v-for="title in sessions.detail.checkboxes" :key="title">{{ title }}</li>
            </ul>
          </div>
          <CommonButton data-testid="review.session.start" @click="sessions.start()">{{
            t('review.session.start', { sha: sha7(sessions.detail.headSha) })
          }}</CommonButton>
        </div>
        <details v-if="sessions.detail.body" class="text-xs" data-testid="review.session.description">
          <summary
            class="text-text-2 cursor-default font-medium"
            data-testid="review.session.descriptionToggle"
          >
            {{ t('review.session.description') }}
          </summary>
          <p class="text-text-2 mt-1 break-words whitespace-pre-wrap">{{ sessions.detail.body }}</p>
        </details>
      </div>
      <footer v-if="session" class="border-line flex shrink-0 items-center gap-2 border-t px-4 py-2">
        <span
          v-if="plain"
          class="text-text-3 min-w-0 flex-1 truncate text-xs"
          data-testid="review.session.checklistName"
          >{{ session.checklist.name }}</span
        >
        <span
          v-else
          class="text-text-3 min-w-0 flex-1 truncate text-xs"
          data-testid="review.session.tested"
          >{{
            t('review.session.tested', { sha: sha7(session.testedSha), checklist: session.checklist.name })
          }}</span
        >
        <CommonDropdownMenu>
          <CommonDropdownMenuTrigger as-child>
            <CommonButton
              variant="ghost"
              size="icon-sm"
              :aria-label="t('review.session.menuOf')"
              :title="t('review.session.menuOf')"
              data-testid="review.session.menu"
            >
              <Ellipsis class="size-4" aria-hidden="true" />
            </CommonButton>
          </CommonDropdownMenuTrigger>
          <CommonDropdownMenuContent align="end">
            <CommonDropdownMenuItem
              :disabled="evidence.items.length === 0"
              :title="evidence.items.length === 0 ? t('review.why.noScreenshots') : undefined"
              data-testid="review.evidence.export"
              @select="store.runCommand('review.exportEvidence')"
            >
              <FolderDown class="size-3.5" aria-hidden="true" />
              {{ t('review.evidence.export') }}
            </CommonDropdownMenuItem>
          </CommonDropdownMenuContent>
        </CommonDropdownMenu>
        <CommonButton
          :disabled-reason="session.state === 'superseded' ? t('review.why.superseded') : undefined"
          data-testid="review.finish"
          @click="finish"
        >
          <Send class="size-3.5" aria-hidden="true" />
          {{ session.explore ? t('review.explore.wrapUpOpen') : t('review.finish.open') }}
          <ShortcutHint command-id="review.finish" />
        </CommonButton>
      </footer>
    </template>
  </section>
</template>
