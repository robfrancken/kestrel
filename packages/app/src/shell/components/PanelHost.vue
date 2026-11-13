<script setup lang="ts">
import {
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
// The segmented look of the v2 parts (CommonTabsList variant="segmented"): a grey track, the chosen tab raised in white.
const SEGMENT =
  'h-8 shrink-0 rounded-[9px] px-3 text-[calc(var(--suite-ui-font-size)*13/14)] font-medium shadow-none';
const SEGMENT_STATE = {
  chosen:
    'bg-background hover:bg-background text-text shadow-[0_0_0_1px_var(--border),0_1px_2px_var(--line-faint)] dark:bg-surface-3 dark:hover:bg-surface-3',
  idle: 'text-text-2 hover:text-text hover:bg-transparent dark:hover:bg-transparent',
} as const;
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
          :class="
            card
              ? 'bg-neutral-soft max-w-full gap-0.5 overflow-x-auto rounded-[12px] p-[3px]'
              : 'h-full flex-1 gap-1'
          "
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
                ? [SEGMENT, SEGMENT_STATE[panel.id === active?.id ? 'chosen' : 'idle']]
                : [
                    'relative h-full rounded-none px-2.5 hover:bg-transparent dark:hover:bg-transparent',
                    panel.id === active?.id ? 'text-text' : 'text-text-2 hover:text-text font-normal',
                  ]
            "
            role="tab"
            :aria-selected="panel.id === active?.id"
            :data-testid="`shell.panel.${location}.tab.${panel.id}`"
            @click="shell.panels.open(panel.id)"
          >
            <component
              :is="panel.icon"
              v-if="!card"
              class="size-3.5"
              :class="{ 'text-accent-strong': panel.id === active?.id }"
            />
            {{ t(panel.title) }}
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
