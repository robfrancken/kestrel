<script setup lang="ts">
import { Eye, EyeOff, ImageUp, Trash2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { EVIDENCE_ACCEPT } from '../composables/evidence';
import { useReviewWindowStore } from '../stores/window';

// The design mock-up's controls in the review window's strip (review Phase 3 plan §3.2.2, PR 11, REVIEW-20), in design
// mode: Overlay a mock-up… (a PNG, JPEG or WebP picked here), its opacity, the arrow keys to nudge it (⇧ for 10 px),
// Follow the page's scroll, Difference, Hide/Show (also `O`; hidden, it keeps its place), and Remove. The image is sent
// to the core, which walks it and stores nothing.
const { t } = useI18n();
const windows = useReviewWindowStore();

const file = useTemplateRef<HTMLInputElement>('file');
const state = computed(() => windows.overlay);

function onPick(event: Event): void {
  const input = event.target as HTMLInputElement;
  const picked = input.files?.[0];
  input.value = '';
  if (picked) void windows.showOverlay(picked);
}

function onOpacity(event: Event): void {
  windows.adjustOverlay({ opacity: Number((event.target as HTMLInputElement).value) / 100 });
}

const STEPS: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** The arrow keys nudge the mock-up by a pixel, ⇧ by 10, and `O` shows or hides it; not while the slider has them. */
function onKeydown(event: KeyboardEvent): void {
  const step = STEPS[event.key];
  const toggle = event.key.toLowerCase() === 'o';
  const shown = state.value;
  if ((!step && !toggle) || !shown || event.metaKey || event.ctrlKey || event.altKey) return;
  if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return;
  event.preventDefault();
  if (!step) {
    windows.adjustOverlay({ visible: !shown.visible });
    return;
  }
  const by = event.shiftKey ? 10 : 1;
  windows.adjustOverlay({ offset: { x: shown.offset.x + step[0] * by, y: shown.offset.y + step[1] * by } });
}
</script>

<template>
  <div
    class="focus-visible:ring-ring flex flex-wrap items-center gap-2 rounded-[var(--suite-radius-control)] text-xs outline-none focus-visible:ring-2"
    role="group"
    tabindex="0"
    :aria-label="t('review.overlay.label')"
    :aria-description="state ? t('review.overlay.keys') : undefined"
    data-testid="review.overlay.controls"
    @keydown="onKeydown"
  >
    <input
      ref="file"
      type="file"
      class="sr-only"
      tabindex="-1"
      :accept="EVIDENCE_ACCEPT"
      :aria-label="t('review.overlay.pick')"
      data-testid="review.overlay.file"
      @change="onPick"
    />
    <CommonButton variant="outline" size="xs" data-testid="review.overlay.pick" @click="file?.click()">
      <ImageUp class="size-3.5" aria-hidden="true" />
      {{ state ? t('review.overlay.replace') : t('review.overlay.pick') }}
    </CommonButton>
    <template v-if="state">
      <label for="review-overlay-opacity" class="text-text-2">{{ t('review.overlay.opacity') }}</label>
      <input
        id="review-overlay-opacity"
        type="range"
        min="10"
        max="90"
        step="5"
        class="w-28"
        :value="Math.round(state.opacity * 100)"
        :aria-valuetext="`${Math.round(state.opacity * 100)}%`"
        data-testid="review.overlay.opacity"
        @input="onOpacity"
      />
      <span class="text-text-3 font-mono tabular-nums" data-testid="review.overlay.offset">{{
        t('review.overlay.offsetText', { x: state.offset.x, y: state.offset.y })
      }}</span>
      <CommonButton
        :variant="state.follow ? 'secondary' : 'ghost'"
        size="xs"
        :aria-pressed="state.follow"
        data-testid="review.overlay.follow"
        @click="windows.adjustOverlay({ follow: !state.follow })"
        >{{ t('review.overlay.follow') }}</CommonButton
      >
      <CommonButton
        :variant="state.blend === 'difference' ? 'secondary' : 'ghost'"
        size="xs"
        :aria-pressed="state.blend === 'difference'"
        data-testid="review.overlay.difference"
        @click="windows.adjustOverlay({ blend: state.blend === 'difference' ? 'normal' : 'difference' })"
        >{{ t('review.overlay.difference') }}</CommonButton
      >
      <CommonButton
        variant="ghost"
        size="xs"
        aria-keyshortcuts="O"
        data-testid="review.overlay.toggle"
        @click="windows.adjustOverlay({ visible: !state.visible })"
      >
        <component :is="state.visible ? EyeOff : Eye" class="size-3.5" aria-hidden="true" />
        {{ state.visible ? t('review.overlay.hide') : t('review.overlay.show') }}
      </CommonButton>
      <CommonButton
        variant="ghost"
        size="xs"
        data-testid="review.overlay.remove"
        @click="windows.removeOverlay()"
      >
        <Trash2 class="size-3.5" aria-hidden="true" />
        {{ t('review.overlay.remove') }}
      </CommonButton>
    </template>
  </div>
</template>
