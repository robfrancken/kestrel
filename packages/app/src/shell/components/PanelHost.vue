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

// The right or bottom panel: one view at a time, chosen from the panels registered for that location. Its tabs use the
// tab strip's underline (design-language design §3 item 3).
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
const active = computed(
  () => panels.value.find((p) => p.id === shell.panels.active(props.location)) ?? panels.value[0] ?? null,
);
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" :data-testid="`shell.panel.${location}`">
    <div class="border-line flex h-8 shrink-0 items-center gap-1 border-b px-1.5">
      <!-- Only tabs in the tab list; Close sits beside it (WP 3.6, A11Y-2). -->
      <div
        class="flex h-full min-w-0 flex-1 items-stretch gap-1"
        role="tablist"
        :aria-label="t('shell.panel.tabs')"
      >
        <CommonButton
          v-for="panel in panels"
          :key="panel.id"
          size="sm"
          variant="ghost"
          class="relative h-full rounded-none px-2.5 hover:bg-transparent dark:hover:bg-transparent"
          :class="panel.id === active?.id ? 'text-text' : 'text-text-2 hover:text-text font-normal'"
          role="tab"
          :aria-selected="panel.id === active?.id"
          :data-testid="`shell.panel.${location}.tab.${panel.id}`"
          @click="shell.panels.open(panel.id)"
        >
          <component
            :is="panel.icon"
            class="size-3.5"
            :class="{ 'text-accent-strong': panel.id === active?.id }"
          />
          {{ t(panel.title) }}
          <span
            v-if="panel.id === active?.id"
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
</template>
