<script setup lang="ts">
import type { BrowserHost } from '@suite/contracts';
import { ArrowLeft, ArrowRight, Camera, ExternalLink, RotateCw, ShieldAlert, X } from '@lucide/vue';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { isLoopbackName } from '../composables/model';
import { hostKey, SERVICE_PORTS } from '../composables/window';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useReviewWindowStore } from '../stores/window';
import OverlayControls from './OverlayControls.vue';

// The review window's strip (review Phase 3 plan §3.1.1, PR 10, REVIEW-18), under the target bar while the session's
// window is open: the address (query values elided, as the core reports it) with Go, Back, Forward and Reload;
// Capture (also ⇧⌘S in the review window), for the focused step or the first unanswered one; Blocked (n), the hosts the
// page tried to reach, each with Allow for this window and Always allow for the repository (a port that looks like a
// database or a service warned about), and Open in browser for a refused https popup; Close. Everything the page sent
// is shown as text. Phase 3 plan §3.2.2 (PR 11): in design mode, the mock-up overlay's controls.
const { t } = useI18n();
const review = useReviewStore();
const windows = useReviewWindowStore();
const sessions = useSessionStore();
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

function onKeydown(event: KeyboardEvent): void {
  if (event.key !== 'Enter') return;
  event.preventDefault();
  go();
}

const service = (host: BrowserHost): boolean => SERVICE_PORTS.includes(host.port);
</script>

<template>
  <section
    v-if="browser"
    class="bg-surface-2 border-line grid gap-2 rounded-[var(--suite-radius-card)] border px-3 py-2"
    :aria-label="t('review.window.label')"
    data-testid="review.window.strip"
    :data-browser-id="browser.id"
  >
    <div class="flex flex-wrap items-center gap-1.5">
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('review.window.back')"
        :title="t('review.window.back')"
        data-testid="review.window.back"
        @click="windows.navigate('back')"
      >
        <ArrowLeft class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('review.window.forward')"
        :title="t('review.window.forward')"
        data-testid="review.window.forward"
        @click="windows.navigate('forward')"
      >
        <ArrowRight class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('review.window.reload')"
        :title="t('review.window.reload')"
        data-testid="review.window.reload"
        @click="windows.navigate('reload')"
      >
        <RotateCw class="size-3.5" aria-hidden="true" />
      </CommonButton>
      <label for="review-window-address" class="sr-only">{{ t('review.window.address') }}</label>
      <CommonInput
        id="review-window-address"
        v-model="address"
        class="h-7 min-w-48 flex-1 font-mono text-xs"
        inputmode="url"
        spellcheck="false"
        :aria-describedby="windows.notCovered ? 'review-window-not-covered' : undefined"
        data-testid="review.window.address"
        @keydown="onKeydown"
      />
      <CommonButton variant="outline" size="xs" data-testid="review.window.go" @click="go">{{
        t('review.window.go')
      }}</CommonButton>
      <CommonButton size="xs" data-testid="review.window.capture" @click="windows.capture()">
        <Camera class="size-3.5" aria-hidden="true" />
        {{ t('review.window.capture') }}
      </CommonButton>
      <CommonButton
        variant="outline"
        size="xs"
        :disabled="browser.blocked.length === 0"
        :title="browser.blocked.length === 0 ? t('review.why.nothingBlocked') : undefined"
        :aria-expanded="showBlocked"
        aria-controls="review-window-blocked"
        data-testid="review.window.blocked"
        @click="showBlocked = !showBlocked"
      >
        <ShieldAlert class="size-3.5" aria-hidden="true" />
        {{ t('review.window.blocked', { n: browser.blocked.length }) }}
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="icon-sm"
        :aria-label="t('review.window.close')"
        :title="t('review.window.close')"
        data-testid="review.window.close"
        @click="windows.close()"
      >
        <X class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <OverlayControls v-if="design" />
    <p
      v-if="windows.notCovered"
      id="review-window-not-covered"
      class="text-danger text-xs"
      role="alert"
      data-testid="review.window.notCovered"
    >
      {{ t('review.window.notCovered', { host: windows.notCovered }) }}
    </p>
    <div
      v-if="windows.crashed"
      class="bg-warning-soft text-text flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] px-3 py-1.5 text-xs"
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
    <ul
      v-if="showBlocked && browser.blocked.length > 0"
      id="review-window-blocked"
      class="grid gap-1"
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
  </section>
</template>
