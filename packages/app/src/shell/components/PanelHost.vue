<script setup lang="ts">
import {
  COMMON_SEGMENTED_ITEM,
  COMMON_SEGMENTED_TRACK,
  CommonButton,
  CommonTooltip,
  CommonTooltipContent,
  CommonTooltipProvider,
  CommonTooltipTrigger,
} from '@suite/ui-kit';
import { X } from '@lucide/vue';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { inApplet } from '../registry';
import { useShellInternal } from '../use-shell';
import LazyFeatureComponent from './LazyFeatureComponent.vue';

// The right or bottom panel: one view at a time, chosen from the panels registered for that location, whichever
// features contribute them (snippets, history, saved queries…), so features share it without importing each other.
// The bottom panel's tabs use the tab strip's underline (design-language design §3 item 3); the right panel is a card
// with segmented tabs (UI design pass v2, board NebSnippets: Snippets and History as tabs in one card).
const props = defineProps<{ location: 'right' | 'bottom' }>();
const shell = useShellInternal();
const { t } = useI18n();
const panels = computed(() =>
  shell.registry.panels.filter(
    (p) =>
      p.location === props.location &&
      inApplet(shell.registry.appletOf.panel.get(p.id), shell.workspace.activeApplet) &&
      (p.when?.(shell.context.view) ?? true),
  ),
);
/** The right panel draws as a v2 card with segmented tabs. */
const card = computed(() => props.location === 'right');
// The segmented look of the v2 parts (ui-kit's, which CommonTabsList variant="segmented" draws too); the ghost
// button's hover fill is turned off, so only the chosen tab is raised.
// The card's tabs fit its width (a track that scrolled cut "Saved queries" at the card's edge and hid Snippets past
// it): the chosen tab shows its icon and name, the others their icon alone, with the name in the tooltip and for
// screen readers.
const SEGMENT = [
  'h-8 shrink-0 text-[calc(var(--suite-ui-font-size)*13/14)] font-medium shadow-none hover:bg-transparent dark:hover:bg-transparent',
  COMMON_SEGMENTED_ITEM,
];
const active = computed(
  () => panels.value.find((p) => p.id === shell.panels.active(props.location)) ?? panels.value[0] ?? null,
);
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col"
    :class="card ? 'p-3' : ''"
    :data-testid="`shell.panel.${location}`"
  >
    <div
      class="flex min-h-0 flex-1 flex-col"
      :class="
        card
          ? 'bg-background overflow-hidden rounded-[14px] shadow-[0_0_0_1px_var(--border),0_1px_3px_var(--line-faint)] dark:bg-card'
          : ''
      "
    >
      <div
        class="flex shrink-0 items-center gap-1"
        :class="card ? 'px-3 pt-3 pb-1' : 'border-line h-8 border-b px-1.5'"
      >
        <!-- Only tabs in the tab list; Close sits beside it (WP 3.6, A11Y-2). -->
        <div
          class="flex min-w-0 items-stretch"
          :class="card ? ['min-w-0', COMMON_SEGMENTED_TRACK] : 'h-full flex-1 gap-1'"
          role="tablist"
          :aria-label="t('shell.panel.tabs')"
        >
          <CommonButton
            v-for="panel in panels"
            :key="panel.id"
            size="sm"
            variant="ghost"
            :class="
              card
                ? [SEGMENT, panel.id === active?.id ? '' : 'px-2.5']
                : [
                    'relative h-full rounded-none px-2.5 hover:bg-transparent dark:hover:bg-transparent',
                    panel.id === active?.id ? 'text-text' : 'text-text-2 hover:text-text font-normal',
                  ]
            "
            role="tab"
            :aria-selected="panel.id === active?.id"
            :title="card ? t(panel.title) : undefined"
            :data-testid="`shell.panel.${location}.tab.${panel.id}`"
            @click="shell.panels.open(panel.id)"
          >
            <component
              :is="panel.icon"
              v-if="!card || panel.id !== active?.id"
              class="size-3.5"
              :class="{ 'text-accent-strong': !card && panel.id === active?.id }"
              aria-hidden="true"
            />
            <span :class="card && panel.id !== active?.id ? 'sr-only' : 'truncate'">{{
              t(panel.title)
            }}</span>
            <span
              v-if="!card && panel.id === active?.id"
              class="bg-selection-bar absolute inset-x-[8px] bottom-[-1px] h-[2px] rounded-[2px]"
              aria-hidden="true"
            />
          </CommonButton>
        </div>
        <CommonTooltipProvider :delay-duration="400">
          <CommonTooltip>
            <CommonTooltipTrigger as-child>
              <CommonButton
                class="ml-auto"
                size="icon"
                variant="ghost"
                :aria-label="t('shell.panel.close')"
                :data-testid="`shell.panel.${location}.close`"
                @click="shell.panels.close(location)"
              >
                <X class="size-3.5" />
              </CommonButton>
            </CommonTooltipTrigger>
            <CommonTooltipContent :data-testid="`shell.panel.${location}.close.tooltip`">{{
              t(`shell.panel.closeTip.${location}`)
            }}</CommonTooltipContent>
          </CommonTooltip>
        </CommonTooltipProvider>
      </div>
      <div
        v-if="active"
        class="min-h-0 flex-1 overflow-auto"
        :data-testid="`shell.panel.${location}.${active.id}`"
      >
        <LazyFeatureComponent :loader="active.component" />
      </div>
    </div>
  </div>
</template>
