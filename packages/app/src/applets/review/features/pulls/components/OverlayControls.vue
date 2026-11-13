<script setup lang="ts">
import { Eye, EyeOff, Image as ImageIcon, ImageUp, Trash2 } from '@lucide/vue';
import { CommonButton, CommonCard, CommonIconTile, CommonKbd, CommonSegmented } from '@suite/ui-kit';
import { computed, useTemplateRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { EVIDENCE_ACCEPT } from '../composables/evidence';
import { useReviewWindowStore } from '../stores/window';

// The design mock-up's panel beside the review window's toolbar (review Phase 3 plan §3.2.2, PR 11, REVIEW-20; UI design
// pass v2, board AirWindow), in design mode: Overlay a mock-up… (a PNG, JPEG or WebP picked here); once one is on, its
// file name and the eye (Hide/Show, also `O`; hidden, it keeps its place), its opacity with the percentage, Normal or
// Difference, Follow the page's scroll, the keys as chips (the arrows nudge it, ⇧ by 10 px), Pick another and
// Remove. The image is sent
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

/**
 * The arrow keys nudge the mock-up by a pixel, ⇧ by 10, and `O` shows or hides it; not while the slider or Normal and
 * Difference (a radio group, which the arrows move through) have them.
 */
function onKeydown(event: KeyboardEvent): void {
  const step = STEPS[event.key];
  const toggle = event.key.toLowerCase() === 'o';
  const shown = state.value;
  if ((!step && !toggle) || !shown || event.metaKey || event.ctrlKey || event.altKey) return;
  if ((event.target as HTMLElement | null)?.closest('input, [role="radiogroup"]')) return;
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
  <CommonCard
    class="focus-visible:ring-ring gap-3 px-4 py-4 outline-none focus-visible:ring-2"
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
    <div class="flex items-center gap-2.5">
      <CommonIconTile :size="30" tone="info"><ImageIcon aria-hidden="true" /></CommonIconTile>
      <div class="grid min-w-0 flex-1">
        <span class="text-text text-sm font-semibold">{{ t('review.overlay.title') }}</span>
        <span
          v-if="state && windows.overlayName"
          class="text-text-3 truncate font-mono text-xs"
          translate="no"
          data-testid="review.overlay.name"
          >{{ windows.overlayName }}</span
        >
      </div>
      <CommonButton
        v-if="state"
        variant="ghost"
        size="icon-sm"
        class="text-text-2"
        aria-keyshortcuts="O"
        :title="state.visible ? t('review.overlay.hide') : t('review.overlay.show')"
        data-testid="review.overlay.toggle"
        @click="windows.adjustOverlay({ visible: !state.visible })"
      >
        <component :is="state.visible ? Eye : EyeOff" class="size-4" aria-hidden="true" />
        <span class="sr-only">{{ state.visible ? t('review.overlay.hide') : t('review.overlay.show') }}</span>
      </CommonButton>
      <CommonButton
        v-else
        variant="outline"
        size="sm"
        data-testid="review.overlay.pick"
        @click="file?.click()"
      >
        <ImageUp class="size-3.5" aria-hidden="true" />
        {{ t('review.overlay.pick') }}
      </CommonButton>
    </div>
    <template v-if="state">
      <div class="grid gap-1.5">
        <label
          for="review-overlay-opacity"
          class="text-text-3 text-xs font-medium tracking-[0.04em] uppercase"
          >{{ t('review.overlay.opacity') }}</label
        >
        <div class="flex items-center gap-3">
          <input
            id="review-overlay-opacity"
            type="range"
            min="10"
            max="90"
            step="5"
            class="accent-info min-w-0 flex-1"
            :value="Math.round(state.opacity * 100)"
            :aria-valuetext="`${Math.round(state.opacity * 100)}%`"
            data-testid="review.overlay.opacity"
            @input="onOpacity"
          />
          <span class="text-text w-10 text-right font-mono text-xs tabular-nums">{{
            t('review.overlay.percent', { n: Math.round(state.opacity * 100) })
          }}</span>
        </div>
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <CommonSegmented
          :model-value="state.blend"
          :options="[
            { value: 'normal', label: t('review.overlay.normal') },
            { value: 'difference', label: t('review.overlay.difference') },
          ]"
          :aria-label="t('review.overlay.blend')"
          data-testid="review.overlay"
          @update:model-value="
            (blend) => windows.adjustOverlay({ blend: blend === 'difference' ? 'difference' : 'normal' })
          "
        />
        <CommonButton
          :variant="state.follow ? 'secondary' : 'ghost'"
          size="xs"
          :aria-pressed="state.follow"
          data-testid="review.overlay.follow"
          @click="windows.adjustOverlay({ follow: !state.follow })"
          >{{ t('review.overlay.follow') }}</CommonButton
        >
      </div>
      <div class="text-text-3 flex flex-wrap items-center gap-1.5 text-xs" aria-hidden="true">
        <CommonKbd>{{ t('review.overlay.key.nudge') }}</CommonKbd
        >{{ t('review.overlay.nudge') }}
        <CommonKbd class="ml-1.5">{{ t('review.overlay.key.shift') }}</CommonKbd
        >{{ t('review.overlay.tenPx') }}
        <CommonKbd class="ml-1.5">{{ t('review.overlay.key.toggle') }}</CommonKbd
        >{{ t('review.overlay.toggleKey') }}
        <span class="ml-auto font-mono tabular-nums" data-testid="review.overlay.offset">{{
          t('review.overlay.offsetText', { x: state.offset.x, y: state.offset.y })
        }}</span>
      </div>
      <div class="flex items-center gap-2">
        <CommonButton variant="outline" size="sm" data-testid="review.overlay.pick" @click="file?.click()">{{
          t('review.overlay.replace')
        }}</CommonButton>
        <CommonButton
          variant="ghost"
          size="sm"
          class="text-text-2"
          data-testid="review.overlay.remove"
          @click="windows.removeOverlay()"
        >
          <Trash2 class="size-3.5" aria-hidden="true" />
          {{ t('review.overlay.remove') }}
        </CommonButton>
      </div>
    </template>
  </CommonCard>
</template>
