<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import TabContent from '../tabs/TabContent.vue';
import DropZones from './DropZones.vue';
import TabStrip from '../tabs/TabStrip.vue';
import { useShellInternal } from '../use-shell';

// One pane (WP 5.14, plan §2.10–§3): its strip and its content. A pointer going down in it, or focus entering it,
// makes it the active pane, so commands act on its front tab. Both listen in the capture phase: a tab may stop focusin
// from bubbling (the table tab reports the grid's focus itself). With two or more panes it is a labelled group, drawn
// as its own card (v2, board ShellSplit).
const props = defineProps<{ paneId: string; number: number; count: number }>();
const shell = useShellInternal();
const { t } = useI18n();
const active = computed(() => shell.workspace.activePane?.id === props.paneId);

function enter(event: Event): void {
  if (event.type === 'focusin' && event.target instanceof HTMLElement)
    shell.paneUi.remember(props.paneId, event.target);
  if (!active.value) shell.tabs.focusPane(props.paneId);
}
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-col"
    :class="count > 1 ? 'bg-surface-1 border-line overflow-hidden rounded-[12px] border' : ''"
    :role="count > 1 ? 'group' : undefined"
    :aria-label="count > 1 ? t('shell.split.pane', { n: number, count }) : undefined"
    :data-pane-id="paneId"
    :data-active="String(active)"
    :data-testid="`shell.pane.${number}`"
    @pointerdown.capture="enter"
    @focusin.capture="enter"
  >
    <TabStrip :pane-id="paneId" :number="number" :count="count">
      <template #end><slot name="strip-end" /></template>
    </TabStrip>
    <!-- The drop zones lie over the content while a tab is dragged. -->
    <div class="relative flex min-h-0 flex-1 flex-col">
      <TabContent :pane-id="paneId" :number="number" :count="count" />
      <DropZones :pane-id="paneId" :number="number" />
    </div>
  </div>
</template>
