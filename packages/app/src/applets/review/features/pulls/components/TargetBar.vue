<script setup lang="ts">
import { repoSlug, TargetUrlSchema, type ReviewSession } from '@suite/contracts';
import { Copy, ExternalLink, Eye, FolderOpen, Globe, Link } from '@lucide/vue';
import { CommonButton, CommonCard, CommonIconTile, CommonInput } from '@suite/ui-kit';
import { computed, nextTick, shallowRef, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { targetAction } from '../composables/model';
import { opensInWindow } from '../composables/window';
import { useReviewStore } from '../stores/review';
import { useSessionStore } from '../stores/session';
import { useBranchSiteStore } from '../stores/site';
import { useReviewWindowStore } from '../stores/window';
import SiteTarget from './SiteTarget.vue';

// The target card (review design §4.1; UI design pass v2, boards AirSession and AirRunLocal): "Testing on", where the
// tester tests; with none yet, "Where are you testing?" and the ways to answer as pick cards (Run locally, or Open a
// project folder… without a Project, and Test at a URL…). Run locally (WP 14.7) is the page header's main button
// while there's no target (SessionPanel); it needs sites to register sites.runBranch and a Project for the
// repository: without one the bar offers Open folder as Project….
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
/** No target yet and not typing one: "Where are you testing?" with the ways to answer. */
const choosing = computed(() => !editing.value && props.session.target.kind === 'none');
// A way to answer it: a card with a tile, a title and one line, as the board's pick cards.
const PICK =
  'focus-visible:ring-ring bg-background hover:bg-surface-2 flex items-center gap-3 rounded-[12px] p-3.5 text-left shadow-[0_0_0_1px_var(--border)] outline-none focus-visible:ring-2 dark:bg-card';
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
  <CommonCard class="flex-row flex-wrap items-center gap-2 px-4 py-4" data-testid="review.target">
    <h3
      v-if="choosing"
      class="text-text-3 w-full pb-1 text-xs font-medium tracking-[0.04em] uppercase"
      data-testid="review.target.choose"
    >
      {{ t('review.target.none') }}
    </h3>
    <h3 v-else-if="session.target.kind !== 'site' || editing" class="text-text w-full pb-1 font-semibold">
      {{ t('review.target.heading') }}
    </h3>
    <Globe
      v-if="!choosing && session.target.kind !== 'site'"
      class="text-text-3 size-3.5 shrink-0"
      aria-hidden="true"
    />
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
      <span
        class="text-text min-w-0 flex-1 basis-[calc(100%-2rem)] truncate font-mono text-[calc(var(--suite-ui-font-size)*13/14)]"
        :title="url"
        data-testid="review.target.value"
        >{{ url }}</span
      >
      <CommonButton
        v-if="targetAction(url) === 'open'"
        variant="outline"
        size="sm"
        data-testid="review.target.open"
        @click="store.openLink(url)"
      >
        <ExternalLink class="size-3.5" aria-hidden="true" />
        {{ t('review.target.open') }}
      </CommonButton>
      <CommonButton
        v-else
        variant="outline"
        size="sm"
        data-testid="review.target.copy"
        @click="store.copy(url)"
      >
        <Copy class="size-3.5" aria-hidden="true" />
        {{ t('review.target.copy') }}
      </CommonButton>
      <CommonButton
        v-if="!readOnly"
        variant="ghost"
        size="sm"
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
    <div v-else class="grid w-full gap-3 sm:grid-cols-2">
      <template v-if="!readOnly">
        <button
          v-if="sites.canRun()"
          type="button"
          :class="PICK"
          data-testid="review.target.runLocally"
          @click="sites.runLocally()"
        >
          <CommonIconTile applet="sites" :size="36"><Globe aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 gap-0.5">
            <span class="text-text text-sm font-medium">{{ t('review.target.runLocally') }}</span>
            <span class="text-text-3 text-xs">{{ t('review.target.runLocallyHint') }}</span>
          </span>
        </button>
        <button
          v-else-if="sites.available()"
          type="button"
          :class="PICK"
          :title="openProjectTip"
          data-testid="review.target.openProject"
          @click="sites.openProject()"
        >
          <CommonIconTile applet="sites" :size="36"><FolderOpen aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 gap-0.5">
            <span class="text-text text-sm font-medium">{{ t('review.target.openProject') }}</span>
            <span class="text-text-3 text-xs">{{ openProjectTip }}</span>
          </span>
        </button>
        <button type="button" :class="PICK" data-testid="review.target.url" @click="edit">
          <CommonIconTile :size="36"><Link aria-hidden="true" /></CommonIconTile>
          <span class="grid min-w-0 gap-0.5">
            <span class="text-text text-sm font-medium">{{ t('review.target.testAtUrl') }}</span>
            <span class="text-text-3 text-xs">{{ t('review.target.testAtUrlHint') }}</span>
          </span>
        </button>
      </template>
    </div>
    <CommonButton
      v-if="canOpenWindow"
      variant="outline"
      size="sm"
      data-testid="review.target.openWindow"
      @click="windows.open()"
    >
      <Eye class="size-3.5" aria-hidden="true" />
      {{ t('review.target.openWindow') }}
    </CommonButton>
  </CommonCard>
</template>
