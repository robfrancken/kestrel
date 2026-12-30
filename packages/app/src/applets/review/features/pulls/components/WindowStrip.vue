<script setup lang="ts">
import type { BrowserHost, ReviewBrowser } from '@suite/contracts';
import { ArrowLeft, ArrowRight, Camera, ExternalLink, Flag, Lock, RotateCw, Shield, X } from '@lucide/vue';
import { CommonBadge, CommonButton, CommonCard, CommonInput, CommonSegmented } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoopbackName } from '../composables/model';
import { useHostText } from '../composables/nouns';
import { captureStepId, hostKey, SERVICE_PORTS } from '../composables/window';
import { useFindingsStore } from '../stores/findings';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import OverlayControls from './OverlayControls.vue';

// The review window's toolbar (review Phase 3 plan §3.1.1, PR 10, REVIEW-18; UI design pass v2, board AirWindow), above
// the checklist while the session's window is open: Back, Forward and Reload, the address as a pill (a lock for https;
// query values elided, as the core reports it) with Go, a "#128 · step 5" badge for the step a screenshot or finding
// goes to (the focused one, else the first unanswered), Screenshot (also ⇧⌘S in the review window), File a finding as
// the main action, and Close. Under it, in amber while there are any, the hosts the page tried to reach, each with
// Allow for this window and Always allow for the repository (a port that looks like a database or a service warned
// about), and Open in browser for a refused https popup. A typed address the window may not reach says so with Allow
// for this window, which then opens it, while the field shows the page still on screen (hunt 6 F4, F5). Everything the
// page sent is shown as text. Phase 3 plan §3.2.2 (PR 11): in design mode, the mock-up overlay's panel. §3.6 (WP
// 14.16): with more than one window, which one the strip drives (Site, a persona's, Base and branch); the persona it is
// signed in as; and, side by side, Match base and Match branch, which load one view's page in the other. Hunt 6, design
// call 9: the address keeps room for a whole local address (`http://127.0.0.1:47991/orders`), and the badges and
// actions after it stay one group, so File a finding never wraps on its own: where they don't fit beside the address,
// the group takes the next line.
const { t } = useI18n();
const ht = useHostText();
const review = useReviewStore();
const windows = useReviewWindowStore();
const sessions = useSessionStore();
const findings = useFindingsStore();
const design = computed(() => sessions.session?.mode === 'design');

const browser = computed(() => windows.browser);
const address = shallowRef('');
const showBlocked = shallowRef(false);
const repository = computed(() =>
  review.repository ? `${review.repository.owner}/${review.repository.name}` : '',
);

// Each window starts with its blocked hosts folded away.
watch(
  () => browser.value?.id,
  () => (showBlocked.value = false),
);
watch(
  () => browser.value?.url,
  (url) => {
    if (url !== undefined) address.value = url;
  },
  { immediate: true },
);

function go(): void {
  const typed = address.value.trim();
  if (typed !== '') void windows.navigate({ url: typed });
}

/** The field shows the page on screen: after an address is refused, and on Back, Forward and Reload (hunt 6 F5). */
function showPage(): void {
  address.value = browser.value?.url ?? '';
}
watch(
  () => windows.notCovered,
  (refused) => {
    if (refused) showPage();
  },
);
function move(to: 'back' | 'forward' | 'reload'): void {
  showPage();
  void windows.navigate(to);
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  go();
}

const service = (host: BrowserHost): boolean => SERVICE_PORTS.includes(host.port);

/** The step a screenshot or a finding goes to: the focused one, else the first unanswered (as Capture picks). */
const stepId = computed(() => {
  const session = sessions.session;
  return session ? captureStepId(session.steps, windows.focusedStep) : null;
});
const stepNumber = computed(() => {
  const steps = sessions.session?.steps ?? [];
  const index = steps.findIndex((step) => step.id === stepId.value);
  return index < 0 ? null : index + 1;
});
const secure = computed(() => browser.value?.url.startsWith('https://') ?? false);

/** How the switcher names a window: Site, the persona's label, Base and branch, or both. */
function windowLabel(shown: ReviewBrowser): string {
  const persona = shown.persona?.label;
  if (shown.base)
    return persona ? t('review.window.personaSideBySide', { persona }) : t('review.window.sideBySide');
  return persona ?? t('review.window.plain');
}
const windowOptions = computed(() =>
  windows.opened.map((shown) => ({ value: shown.id, label: windowLabel(shown) })),
);
function fileFinding(): void {
  if (stepId.value !== null) findings.fileFrom(stepId.value);
}
</script>

<template>
  <section
    v-if="browser"
    class="grid gap-3"
    :aria-label="t('review.window.label')"
    data-testid="review.window.strip"
    :data-browser-id="browser.id"
  >
    <div v-if="windows.opened.length > 1" class="flex flex-wrap items-center gap-2">
      <CommonSegmented
        :model-value="browser.id"
        :options="windowOptions"
        :aria-label="t('review.window.windows')"
        data-testid="review.window.pick"
        @update:model-value="windows.pick($event)"
      />
    </div>
    <CommonCard class="gap-0 px-2 py-2">
      <div class="flex flex-wrap items-center gap-1.5">
        <CommonButton
          variant="ghost"
          size="icon-sm"
          class="text-text-2"
          :aria-label="t('review.window.back')"
          :title="t('review.window.back')"
          data-testid="review.window.back"
          @click="move('back')"
        >
          <ArrowLeft class="size-4" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          variant="ghost"
          size="icon-sm"
          class="text-text-2"
          :aria-label="t('review.window.forward')"
          :title="t('review.window.forward')"
          data-testid="review.window.forward"
          @click="move('forward')"
        >
          <ArrowRight class="size-4" aria-hidden="true" />
        </CommonButton>
        <CommonButton
          variant="ghost"
          size="icon-sm"
          class="text-text-2"
          :aria-label="t('review.window.reload')"
          :title="t('review.window.reload')"
          data-testid="review.window.reload"
          @click="move('reload')"
        >
          <RotateCw class="size-4" aria-hidden="true" />
        </CommonButton>
        <div
          class="bg-surface-2 focus-within:ring-ring flex h-9 min-w-[min(100%,22rem)] flex-1 items-center gap-2 rounded-[10px] px-3 shadow-[0_0_0_1px_var(--border)] focus-within:ring-2"
        >
          <Lock
            v-if="secure"
            class="text-success size-3.5 shrink-0"
            :aria-label="t('review.window.secure')"
          />
          <label for="review-window-address" class="sr-only">{{ t('review.window.address') }}</label>
          <CommonInput
            id="review-window-address"
            v-model="address"
            class="h-full min-w-0 flex-1 border-0 bg-transparent px-0 font-mono text-[calc(var(--suite-ui-font-size)*13/14)] shadow-none focus-visible:ring-0 dark:bg-transparent"
            inputmode="url"
            spellcheck="false"
            :aria-describedby="windows.notCovered ? 'review-window-not-covered' : undefined"
            data-testid="review.window.address"
            @keydown="onKeydown"
          />
          <CommonButton
            variant="ghost"
            size="xs"
            class="-mr-1.5"
            data-testid="review.window.go"
            @click="go"
            >{{ t('review.window.go') }}</CommonButton
          >
        </div>
        <div class="ml-auto flex shrink-0 items-center gap-1.5" data-testid="review.window.actions">
          <CommonBadge
            v-if="sessions.session && stepNumber !== null"
            tone="info"
            :dot="false"
            data-testid="review.window.step"
            >{{
              t('review.window.step', {
                number: ht('review.pull.number', { n: sessions.session.number }),
                step: stepNumber,
              })
            }}</CommonBadge
          >
          <CommonBadge
            v-if="browser.persona"
            tone="neutral"
            :dot="false"
            data-testid="review.window.persona"
            >{{ t('review.window.signedInAs', { persona: browser.persona.label }) }}</CommonBadge
          >
          <CommonButton
            variant="outline"
            size="sm"
            data-testid="review.window.capture"
            @click="windows.capture()"
          >
            <Camera class="size-3.5" aria-hidden="true" />
            {{ t('review.window.capture') }}
          </CommonButton>
          <CommonButton
            v-if="stepId !== null"
            size="sm"
            data-testid="review.window.finding"
            @click="fileFinding"
          >
            <Flag class="size-3.5" aria-hidden="true" />
            {{ t('review.window.finding') }}
          </CommonButton>
          <CommonButton
            variant="ghost"
            size="icon-sm"
            class="text-text-2"
            :aria-label="t('review.window.close')"
            :title="t('review.window.close')"
            data-testid="review.window.close"
            @click="windows.close()"
          >
            <X class="size-4" aria-hidden="true" />
          </CommonButton>
        </div>
      </div>
      <div
        v-if="browser.base"
        class="flex flex-wrap items-center gap-1.5 px-1 pt-2"
        data-testid="review.window.sync"
      >
        <CommonButton
          variant="ghost"
          size="xs"
          :title="t('review.window.syncBaseTip')"
          data-testid="review.window.syncBase"
          @click="windows.sync('branch')"
          >{{ t('review.window.syncBase') }}</CommonButton
        >
        <CommonButton
          variant="ghost"
          size="xs"
          :title="t('review.window.syncBranchTip')"
          data-testid="review.window.syncBranch"
          @click="windows.sync('base')"
          >{{ t('review.window.syncBranch') }}</CommonButton
        >
        <span class="text-text-3 min-w-0 flex-1 truncate font-mono text-xs" translate="no">{{
          browser.base.url
        }}</span>
      </div>
      <div
        v-if="windows.notCovered"
        id="review-window-not-covered"
        class="text-danger flex flex-wrap items-center gap-2 px-2 pt-2 text-xs"
        role="alert"
        data-testid="review.window.notCovered"
      >
        <span>{{ t('review.window.notCovered', { host: windows.notCovered.name }) }}</span>
        <span
          v-if="windows.notCovered.host && service(windows.notCovered.host)"
          data-testid="review.window.notCovered.service"
          >{{ t('review.window.service') }}</span
        >
        <CommonButton
          v-if="windows.notCovered.host"
          variant="outline"
          size="xs"
          data-testid="review.window.notCovered.allow"
          @click="windows.allowRefused()"
          >{{ t('review.window.allow') }}</CommonButton
        >
      </div>
    </CommonCard>
    <OverlayControls v-if="design" />
    <div
      v-if="windows.crashed"
      class="bg-warning-soft text-text flex flex-wrap items-center gap-2 rounded-[12px] px-3.5 py-2 text-xs"
      role="status"
      data-testid="review.window.crashed"
    >
      <span class="flex-1">{{ t('review.window.crashed') }}</span>
      <CommonButton
        variant="outline"
        size="xs"
        data-testid="review.window.crashed.reload"
        @click="windows.navigate('reload')"
        >{{ t('review.window.reload') }}</CommonButton
      >
    </div>
    <div
      v-if="browser.blocked.length > 0"
      class="bg-warning-soft grid gap-2 rounded-[12px] px-3.5 py-2.5"
      data-testid="review.window.blockedStrip"
    >
      <div class="flex flex-wrap items-center gap-2">
        <Shield class="text-warning size-3.5 shrink-0" aria-hidden="true" />
        <button
          type="button"
          class="text-warning focus-visible:ring-ring rounded-sm text-xs font-medium outline-none focus-visible:ring-2"
          :aria-expanded="showBlocked"
          aria-controls="review-window-blocked"
          data-testid="review.window.blocked"
          @click="showBlocked = !showBlocked"
        >
          {{ t('review.window.blocked', { n: browser.blocked.length }, browser.blocked.length) }}
        </button>
        <span
          v-for="host in browser.blocked.slice(0, 3)"
          :key="hostKey(host)"
          class="text-text-3 font-mono text-xs"
          translate="no"
          >{{ hostKey(host) }}</span
        >
        <span class="flex-1" />
        <CommonButton
          variant="outline"
          size="sm"
          :aria-expanded="showBlocked"
          aria-controls="review-window-blocked"
          data-testid="review.window.allowSome"
          @click="showBlocked = !showBlocked"
          >{{ t('review.window.allowSome') }}</CommonButton
        >
      </div>
      <ul
        v-if="showBlocked"
        id="review-window-blocked"
        class="border-warning/20 grid gap-1 border-t pt-2"
        :aria-label="t('review.window.blockedLabel')"
        data-testid="review.window.blockedList"
      >
        <li
          v-for="host in browser.blocked"
          :key="hostKey(host)"
          class="flex flex-wrap items-center gap-2 text-xs"
          :data-testid="`review.window.blocked.${hostKey(host)}`"
        >
          <span class="text-text min-w-0 flex-1 truncate font-mono">{{ hostKey(host) }}</span>
          <span class="text-text-3">{{ t('review.window.tries', { n: host.count }, host.count) }}</span>
          <span
            v-if="service(host)"
            class="text-warning w-full"
            :data-testid="`review.window.blocked.${hostKey(host)}.service`"
            >{{ t('review.window.service') }}</span
          >
          <CommonButton
            variant="outline"
            size="xs"
            :data-testid="`review.window.blocked.${hostKey(host)}.allow`"
            @click="windows.allow(host, false)"
            >{{ t('review.window.allow') }}</CommonButton
          >
          <CommonButton
            v-if="!isLoopbackName(host.host) && repository"
            variant="ghost"
            size="xs"
            :data-testid="`review.window.blocked.${hostKey(host)}.remember`"
            @click="windows.allow(host, true)"
            >{{ t('review.window.remember', { repository }) }}</CommonButton
          >
          <CommonButton
            v-if="windows.popups[hostKey(host)]"
            variant="ghost"
            size="xs"
            :data-testid="`review.window.blocked.${hostKey(host)}.open`"
            @click="review.openLink(windows.popups[hostKey(host)]!)"
          >
            <ExternalLink class="size-3.5" aria-hidden="true" />
            {{ t('review.window.openInBrowser') }}
          </CommonButton>
        </li>
      </ul>
    </div>
  </section>
</template>
