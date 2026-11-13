<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { nodeText, tableLabel, testKey } from '../composables/labels';
import type { DiagramTable } from '../model/model';
import { NODE_HEADER, NODE_ROW } from '../model/sizes';
import type { Rect } from '../view/viewport';

// One table on the canvas (WP 5.8 plan §2.5): drawn from the template, so the server's names stay text. Its header,
// then a row per column: the key marker in words (PK, FK, UQ), the name, and the type with "?" when it is nullable.
// Zoomed out it shows the header only, then the box only. The canvas handles its pointer events and keys. UI-27 (board
// NebER): rounded, the focused table's header filled in the database accent, the markers coloured (PK amber, FK the
// accent) beside their words, and names and types in mono.
const props = defineProps<{
  table: DiagramTable;
  box: Rect;
  detail: 'full' | 'header' | 'box';
  compact: boolean;
  focused: boolean;
  highlighted: boolean;
  domId: string;
  label: string;
  /** A stub's second line: in another schema, or not loaded. */
  note: string | null;
}>();
const { t } = useI18n();

const text = computed(() =>
  nodeText(props.table, props.box.width, props.compact, (kind) => t(`erDiagram.marker.${kind}`)),
);
const RADIUS = 10;
/** The header's fill under its text, rounded at the top like the box. */
const headerPath = computed(() => {
  const w = props.box.width;
  return `M0 ${NODE_HEADER}V${RADIUS}Q0 0 ${RADIUS} 0H${w - RADIUS}Q${w} 0 ${w} ${RADIUS}V${NODE_HEADER}Z`;
});
const markerClass = (marker: string): string =>
  marker === t('erDiagram.marker.pk')
    ? 'fill-warning'
    : marker === t('erDiagram.marker.fk')
      ? 'fill-applet-database'
      : 'fill-text-3';
</script>

<template>
  <g
    :id="domId"
    role="button"
    :aria-roledescription="t('erDiagram.node.roledescription')"
    :aria-label="label"
    :data-key="table.key"
    :data-testid="`erDiagram.node.${testKey(table)}`"
    :data-focused="focused ? 'true' : undefined"
    :transform="`translate(${box.x} ${box.y})`"
    class="cursor-default"
  >
    <title v-if="detail !== 'box'">{{ tableLabel(table) }}</title>
    <rect
      :width="box.width"
      :height="box.height"
      :rx="RADIUS"
      vector-effect="non-scaling-stroke"
      class="fill-surface-1"
      :class="[
        focused
          ? 'stroke-applet-database [stroke-width:2]'
          : highlighted
            ? 'stroke-text-2 [stroke-width:1.5]'
            : 'stroke-line-strong',
        table.stub ? '[stroke-dasharray:4_3]' : '',
      ]"
    />
    <template v-if="detail !== 'box'">
      <path
        v-if="focused"
        :d="headerPath"
        class="fill-applet-database"
        data-testid="erDiagram.node.focusHeader"
      />
      <path :d="`M1 ${NODE_HEADER}H${box.width - 1}`" class="stroke-line" />
      <text x="10" y="18" class="font-semibold" :class="focused ? 'fill-background' : 'fill-text'">{{
        text.header
      }}</text>
    </template>
    <template v-if="detail === 'full'">
      <text v-if="note" x="10" :y="NODE_HEADER + 14" class="fill-text-3">{{ note }}</text>
      <g
        v-for="(row, i) in text.rows"
        :key="row.key"
        :transform="`translate(0 ${NODE_HEADER + i * NODE_ROW})`"
        data-testid="erDiagram.node.column"
      >
        <text x="10" y="14" class="font-mono text-[10px] font-semibold" :class="markerClass(row.marker)">{{
          row.marker
        }}</text>
        <text x="34" y="14" class="fill-text font-mono">{{ row.name }}</text>
        <text :x="box.width - 10" y="14" text-anchor="end" class="fill-text-3 font-mono">{{ row.type }}</text>
      </g>
      <text
        v-if="text.hidden > 0"
        x="10"
        :y="NODE_HEADER + text.rows.length * NODE_ROW + 14"
        class="fill-text-3"
        >{{ t('erDiagram.node.more', { n: text.hidden }, text.hidden) }}</text
      >
    </template>
  </g>
</template>
