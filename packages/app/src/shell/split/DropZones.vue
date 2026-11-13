<script setup lang="ts">
import { EDITOR_GROUPS_MAX } from '@suite/contracts';
import { CommonIconTile } from '@suite/ui-kit';
import { Columns2, Layers } from '@lucide/vue';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { useShellInternal } from '../use-shell';
import { allowDrop, dragging, endDrag } from './drag';
import { paneById, panes, type Edge } from './model';

// The drop zones over a pane's content while a tab of this window is dragged (WP 5.14, plan §2.6): the outer quarter
// of each side splits the pane on that edge with the tab, the middle moves the tab into the pane. Edges hide at four
// panes and while the window shows one pane at a time; a zone that would change nothing (a pane's only tab over its
// own pane, a tab over its own pane's middle) doesn't show. The zone under the pointer outlines what the tab would
// fill, tinted, with a tile and what dropping there does (v2, board ShellSplit). For the pointer only: the keyboard has
// the pane commands.
type Zone = Edge | 'center';

const EDGES: Edge[] = ['left', 'right', 'top', 'bottom'];

const props = defineProps<{ paneId: string; number: number }>();
const shell = useShellInternal();
const { t } = useI18n();
const over = shallowRef<Zone | null>(null);

const zones = computed<Zone[]>(() => {
  const drag = dragging.value;
  const layout = shell.workspace.activeBucket?.groups;
  const pane = layout ? paneById(layout, props.paneId) : null;
  if (!drag || !layout || !pane) return [];
  const own = drag.paneId === props.paneId;
  if (own && pane.tabIds.length === 1) return [];
  const edges = shell.workspace.narrow || panes(layout.root).length >= EDITOR_GROUPS_MAX ? [] : EDGES;
  return own ? edges : [...edges, 'center'];
});

/** Where each zone takes the pointer: edges a quarter deep, the middle what is left (all of it without edges). */
const HIT: Record<Zone, string> = {
  left: 'inset-y-0 left-0 w-1/4',
  right: 'inset-y-0 right-0 w-1/4',
  top: 'inset-x-1/4 top-0 h-1/4',
  bottom: 'inset-x-1/4 bottom-0 h-1/4',
  center: 'inset-1/4',
};
/** What the tab would fill. */
const FILL: Record<Zone, string> = {
  left: 'inset-y-1 left-1 w-[calc(50%-0.5rem)]',
  right: 'inset-y-1 right-1 w-[calc(50%-0.5rem)]',
  top: 'inset-x-1 top-1 h-[calc(50%-0.5rem)]',
  bottom: 'inset-x-1 bottom-1 h-[calc(50%-0.5rem)]',
  center: 'inset-1',
};
const hitOf = (zone: Zone): string => (zone === 'center' && zones.value.length === 1 ? 'inset-0' : HIT[zone]);

function hover(event: DragEvent, zone: Zone): void {
  if (allowDrop(event)) over.value = zone;
}

function drop(event: DragEvent, zone: Zone): void {
  const drag = dragging.value;
  if (!allowDrop(event) || !drag) return;
  over.value = null;
  endDrag();
  if (zone === 'center') shell.tabs.moveToPane(drag.tabId, props.paneId);
  else shell.tabs.splitPane(props.paneId, zone, drag.tabId);
}
</script>

<template>
  <div v-if="zones.length > 0" class="absolute inset-0" aria-hidden="true">
    <div
      v-if="over && zones.includes(over)"
      class="bg-accent-soft border-selection-bar text-accent-strong pointer-events-none absolute grid place-content-center justify-items-center gap-2 rounded-[10px] border-2 text-sm font-medium"
      :class="FILL[over]"
      :data-testid="`shell.pane.${number}.drop.fill`"
    >
      <CommonIconTile :size="36" tone="info"
        ><component :is="over === 'center' ? Layers : Columns2"
      /></CommonIconTile>
      {{ over === 'center' ? t('shell.split.dropOpen') : t('shell.split.dropSplit') }}
    </div>
    <div
      v-for="zone in zones"
      :key="zone"
      class="absolute"
      :class="hitOf(zone)"
      :data-testid="`shell.pane.${number}.drop.${zone}`"
      @dragover="hover($event, zone)"
      @dragleave="over = over === zone ? null : over"
      @drop="drop($event, zone)"
    />
  </div>
</template>
