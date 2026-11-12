<script setup lang="ts">
import { repoSlug, TargetUrlSchema, type ReviewSession } from '@suite/contracts';
import { AppWindow, Copy, ExternalLink, Globe } from '@lucide/vue';
import { CommonButton, CommonInput } from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetAction } from '../composables/model';
import { opensInWindow } from '../composables/window';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useBranchSiteStore } from '../stores/site';
import { useReviewWindowStore } from '../stores/window';
import SiteTarget from './SiteTarget.vue';

// The target bar (review design §4.1): where the tester tests. Run locally (primary, WP 14.7) shows only while sites
// registers sites.runBranch, and needs a Project for the repository: without one it offers Open folder as Project….
// Test at a URL… is the standalone path (§2.1): the URL, Open (what main opens: https, or a local site over http;
// Copy for any other) and Change…. A branch site is SiteTarget's. Phase 3 plan §3.1.1 (PR 10): Open in review window,
// for a target main opens or a branch site that serves, while the session has no window open.
const props = defineProps<{ session: ReviewSession }>();
const { t } = useI18n();
const store = useReviewStore();
const sessions = useSessionStore();
const sites = useBranchSiteStore();
const windows = useReviewWindowStore();

const editing = shallowRef(false);
const draft = shallowRef('');
const invalid = shallowRef(false);
const input = useTemplateRef<InstanceType<typeof CommonInput>>('input');
const url = computed(() => (props.session.target.kind === 'url' ? props.session.target.url : null));
const readOnly = computed(() => props.session.state === 'superseded');
/** Open folder as Project…'s tooltip names the repository whose folder it wants. */
const openProjectTip = computed(() =>
  store.repository
    ? t('review.target.openProjectTip', { repository: repoSlug(store.repository) })
    : t('review.target.openProjectTipAny'),
);
const canOpenWindow = computed(
  () =>
    !editing.value && windows.browser === null && opensInWindow(props.session, sites.view.kind === 'serving'),
);

async function edit(): Promise<void> {
  draft.value = url.value ?? 'https://';
  invalid.value = false;
  editing.value = true;
  await nextTick();
  (input.value?.$el as HTMLInputElement | undefined)?.focus();
}

async function saveUrl(): Promise<void> {
  const parsed = TargetUrlSchema.safeParse(draft.value);
  invalid.value = !parsed.success;
  if (!parsed.success) return;
  await sessions.setTarget({ kind: 'url', url: parsed.data });
  editing.value = false;
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Enter') void saveUrl();
  else if (event.key === 'Escape') editing.value = false;
  else return;
  event.preventDefault();
  event.stopPropagation();
}
</script>

<template>
  <div
    class="bg-surface-2 border-line flex min-h-10 flex-wrap items-center gap-2 rounded-[var(--suite-radius-card)] border px-3 py-1.5"
    data-testid="review.target"
  >
    <Globe class="text-text-3 size-3.5 shrink-0" aria-hidden="true" />
    <template v-if="editing">
      <label for="review-target-url" class="sr-only">{{ t('review.target.urlLabel') }}</label>
      <CommonInput
        id="review-target-url"
        ref="input"
        v-model="draft"
        class="h-7 min-w-48 flex-1 font-mono text-xs"
        inputmode="url"
        spellcheck="false"
        :aria-invalid="invalid"
        :aria-describedby="invalid ? 'review-target-invalid' : undefined"
        data-testid="review.target.urlInput"
        @keydown="onKeydown"
      />
      <CommonButton size="xs" data-testid="review.target.save" @click="saveUrl">{{
        t('review.target.save')
      }}</CommonButton>
      <CommonButton variant="ghost" size="xs" data-testid="review.target.cancel" @click="editing = false">{{
        t('review.target.cancel')
      }}</CommonButton>
      <p
        v-if="invalid"
        id="review-target-invalid"
        class="text-danger w-full text-xs"
        role="alert"
        data-testid="review.target.invalid"
      >
        {{ t('review.target.invalid') }}
      </p>
    </template>
    <template v-else-if="url">
      <span class="text-text min-w-0 flex-1 truncate font-mono text-xs" data-testid="review.target.value">{{
        url
      }}</span>
      <CommonButton
        v-if="targetAction(url) === 'open'"
        variant="outline"
        size="xs"
        data-testid="review.target.open"
        @click="store.openLink(url)"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />
        {{ t('review.target.open') }}
      </CommonButton>
      <CommonButton
        v-else
        variant="outline"
        size="xs"
        data-testid="review.target.copy"
        @click="store.copy(url)"
      >
        <Copy class="size-3.5" aria-hidden="true" />
        {{ t('review.target.copy') }}
      </CommonButton>
      <CommonButton
        v-if="!readOnly"
        variant="ghost"
        size="xs"
        data-testid="review.target.change"
        @click="edit"
        >{{ t('review.target.change') }}</CommonButton
      >
    </template>
    <SiteTarget
      v-else-if="session.target.kind === 'site'"
      :session="session"
      :branch="session.target.branch"
      :read-only="readOnly"
      @change="edit"
    />
    <template v-else>
      <span class="text-text-2 min-w-0 flex-1 text-xs">{{ t('review.target.none') }}</span>
      <template v-if="!readOnly">
        <CommonButton
          v-if="sites.canRun()"
          size="xs"
          data-testid="review.target.runLocally"
          @click="sites.runLocally()"
          >{{ t('review.target.runLocally') }}</CommonButton
        >
        <CommonButton
          v-else-if="sites.available()"
          variant="outline"
          size="xs"
          :title="openProjectTip"
          data-testid="review.target.openProject"
          @click="sites.openProject()"
          >{{ t('review.target.openProject') }}</CommonButton
        >
        <CommonButton variant="outline" size="xs" data-testid="review.target.url" @click="edit">{{
          t('review.target.testAtUrl')
        }}</CommonButton>
      </template>
    </template>
    <CommonButton
      v-if="canOpenWindow"
      variant="outline"
      size="xs"
      data-testid="review.target.openWindow"
      @click="windows.open()"
    >
      <AppWindow class="size-3.5" aria-hidden="true" />
      {{ t('review.target.openWindow') }}
    </CommonButton>
  </div>
</template>
