<script setup lang="ts">
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import { clip, markerOf, shown, tableLabel, testKey } from '../composables/labels';
import type { DiagramTable } from '../model/model';
import { drawnColumns, NODE_HEADER, NODE_ROW } from '../model/sizes';
import type { Rect } from '../view/viewport';

// One table on the canvas (WP 5.8 plan §2.5): drawn from the template, so the server's names stay text. Its header,
// then a row per column: the key marker in words (PK, FK, UQ), the name, and the type with "?" when it is nullable.
// Zoomed out it shows the header only, then the box only. The canvas handles its pointer events and keys.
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

/** Characters that fit on a line of this node (Geist Mono 12 px). */
const fits = computed(() => Math.max(Math.floor((props.box.width - 20) / 7.2), 4));
const header = computed(() => clip(tableLabel(props.table), fits.value));
const rows = computed(() => {
  const { columns, hidden } = drawnColumns(props.table, props.compact);
  return {
    hidden,
    columns: columns.map((column) => {
      const type = clip(shown(column.dataType), 18) + (column.nullable ? ' ?' : '');
      const marker = markerOf(column);
      return {
        key: column.name,
        marker: marker ? t(`erDiagram.marker.${marker}`) : '',
        name: clip(shown(column.name), Math.max(fits.value - 5 - [...type].length, 3)),
        type,
      };
    }),
  };
});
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
      rx="5"
      vector-effect="non-scaling-stroke"
      class="fill-surface-1"
      :class="[
        focused
          ? 'stroke-ring [stroke-width:2.5]'
          : highlighted
            ? 'stroke-text-2 [stroke-width:1.5]'
            : 'stroke-line-strong',
        table.stub ? '[stroke-dasharray:4_3]' : '',
      ]"
    />
    <template v-if="detail !== 'box'">
      <path :d="`M1 ${NODE_HEADER}H${box.width - 1}`" class="stroke-line" />
      <text x="10" y="18" class="fill-text font-semibold">{{ header }}</text>
    </template>
    <template v-if="detail === 'full'">
      <text v-if="note" x="10" :y="NODE_HEADER + 14" class="fill-text-3">{{ note }}</text>
      <g
        v-for="(row, i) in rows.columns"
        :key="row.key"
        :transform="`translate(0 ${NODE_HEADER + i * NODE_ROW})`"
        data-testid="erDiagram.node.column"
      >
        <text x="10" y="14" class="fill-text-3">{{ row.marker }}</text>
        <text x="34" y="14" class="fill-text">{{ row.name }}</text>
        <text :x="box.width - 10" y="14" text-anchor="end" class="fill-text-3">{{ row.type }}</text>
      </g>
      <text
        v-if="rows.hidden > 0"
        x="10"
        :y="NODE_HEADER + rows.columns.length * NODE_ROW + 14"
        class="fill-text-3"
        >{{ t('erDiagram.node.more', { n: rows.hidden }, rows.hidden) }}</text
      >
    </template>
  </g>
</template>
