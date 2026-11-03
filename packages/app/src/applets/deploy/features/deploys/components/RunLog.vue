<script setup lang="ts">
import { Copy } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, nextTick, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShell } from '#app/shell/use-shell';
import { logText } from '../composables/log';
import { useRunStore } from '../stores/run';

// The run's log (deploy applet design §4.1 "Log"): monospace, virtualised, role="log", ANSI codes stripped, following
// the end until the user scrolls up and again once they scroll back down, and Copy. The text is the server's own
// output (masked there and by the core): it renders as text, never HTML, and only step changes are announced.
const ROW_PX = 18;
const { t } = useI18n();
const ctx = useShell();
const store = useRunStore();

const rows = computed(() =>
  store.log.partial === '' ? store.log.lines : [...store.log.lines, store.log.partial],
);
/** Why Copy is off: the log has no lines yet. */
const copyOff = computed(() => (rows.value.length === 0 ? t('deploy.off.runLog') : null));
const follow = shallowRef(true);
const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => ROW_PX,
    getItemKey: (index: number) => store.log.first + index,
    overscan: 20,
    initialRect: { width: 800, height: 400 },
  })),
);

watch(rows, async () => {
  await nextTick();
  const el = scroller.value;
  if (follow.value && el) el.scrollTop = el.scrollHeight;
});

function onScroll(): void {
  const el = scroller.value;
  if (el) follow.value = el.scrollHeight - el.scrollTop - el.clientHeight <= 4;
}

async function copy(): Promise<void> {
  await ctx.platform.clipboard.writeText(logText(store.log));
  ctx.toasts.show({ kind: 'success', title: t('deploy.run.copied') });
}
</script>

<template>
  <section class="flex min-h-0 flex-1 flex-col gap-1.5">
    <div class="flex shrink-0 items-center gap-2">
      <h3 class="text-text-2 text-xs font-medium">{{ t('deploy.run.log') }}</h3>
      <span v-if="store.log.dropped > 0" class="text-text-3 text-xs">{{
        t('deploy.run.dropped', { n: store.log.dropped }, store.log.dropped)
      }}</span>
      <CommonButton
        size="sm"
        variant="ghost"
        class="ml-auto"
        :disabled-reason="copyOff"
        data-testid="deploy.run.copy"
        @click="copy"
      >
        <Copy class="size-3.5" aria-hidden="true" />
        {{ t('deploy.run.copy') }}
      </CommonButton>
    </div>
    <p v-if="copyOff" class="text-text-3 shrink-0 text-xs" data-testid="deploy.run.copy.disabledReason">
      {{ copyOff }}
    </p>
    <div
      ref="scroller"
      role="log"
      aria-live="off"
      tabindex="0"
      class="bg-surface-2 focus-visible:ring-ring min-h-0 flex-1 overflow-auto rounded-md font-mono text-[12.5px] outline-none focus-visible:ring-2"
      :aria-label="t('deploy.run.log')"
      data-testid="deploy.run.log"
      @scroll.passive="onScroll"
    >
      <div
        class="relative min-w-full"
        :style="{ height: `${virtualizer.getTotalSize()}px`, width: 'max-content' }"
      >
        <div
          v-for="item in virtualizer.getVirtualItems()"
          :key="String(item.key)"
          class="text-text-2 absolute top-0 left-0 min-w-full px-3 whitespace-pre"
          :style="{
            height: `${ROW_PX}px`,
            lineHeight: `${ROW_PX}px`,
            transform: `translateY(${item.start}px)`,
          }"
          data-log-line
          v-text="rows[item.index] ?? ''"
        />
      </div>
    </div>
  </section>
</template>
