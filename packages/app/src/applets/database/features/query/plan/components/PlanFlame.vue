<script setup lang="ts">
import type { ExplainPlan } from '@suite/contracts';
import { useElementSize } from '@vueuse/core';
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { clipLabel, FLAME_ROW, flameHeight, flameRects, stepLabel, type FlameRect } from '../flame';
import { highlightsByNode, measureOf, type WidthBy } from '../model';

// The plan as a flame graph (WP 5.9 plan Task F2a): an SVG drawn from the template, never from markup strings, so the
// database's text stays text. A WAI-ARIA tree: focus stays on the SVG and aria-activedescendant names the current
// rect. The tree's keys: ↑ ↓ move in tree order, → goes to the first child and ← to the parent, Home and End, and
// Enter or Space selects. Highlighted steps are filled with the warning token.

const props = defineProps<{ plan: ExplainPlan; widthBy: WidthBy; selected: string | null }>();
const emit = defineEmits<{ select: [id: string] }>();
const { t } = useI18n();
const prefix = useId();

const box = useTemplateRef<HTMLElement>('box');
// Before the first measurement (and where nothing is laid out), a usual width.
const { width: measured } = useElementSize(box, { width: 800, height: 0 });
const width = computed(() => Math.max(Math.floor(measured.value), 320));

const rects = computed(() => flameRects(props.plan.root, measureOf(props.plan, props.widthBy), width.value));
const height = computed(() => flameHeight(rects.value));
const indexById = computed(() => new Map(rects.value.map((rect, index) => [rect.id, index])));
const highlighted = computed(() => highlightsByNode(props.plan));

const cursor = shallowRef<string>(props.selected ?? props.plan.root.id);
watch(
  () => props.plan,
  (plan) => (cursor.value = props.selected ?? plan.root.id),
);
const cursorIndex = computed(() => indexById.value.get(cursor.value) ?? 0);
const cursorRect = computed(() => rects.value[cursorIndex.value]);

const rectId = (id: string): string => `${prefix}-flame-${encodeURIComponent(id)}`;
const label = (rect: FlameRect): string =>
  rect.node ? stepLabel(rect.node) : t('query.plan.flame.more', { n: rect.merged }, rect.merged);
const text = (rect: FlameRect): string =>
  clipLabel(rect.node ? stepLabel(rect.node) : `+${rect.merged}`, rect.w);

function fill(rect: FlameRect): string {
  if (!rect.node) return 'fill-surface-2 stroke-line';
  const base = highlighted.value.has(rect.id)
    ? 'fill-warning-soft stroke-warning'
    : 'fill-accent-soft stroke-line';
  if (props.selected === rect.id) return `${base} stroke-selection-bar [stroke-width:1.5]`;
  return base;
}

function moveTo(index: number): void {
  const rect = rects.value[index];
  if (rect) cursor.value = rect.id;
}

function choose(rect: FlameRect): void {
  cursor.value = rect.id;
  if (rect.node) emit('select', rect.id);
}

function onKeydown(event: KeyboardEvent): void {
  const index = cursorIndex.value;
  const rect = rects.value[index];
  if (!rect) return;
  switch (event.key) {
    case 'ArrowDown':
      moveTo(Math.min(rects.value.length - 1, index + 1));
      break;
    case 'ArrowUp':
      moveTo(Math.max(0, index - 1));
      break;
    case 'Home':
      moveTo(0);
      break;
    case 'End':
      moveTo(rects.value.length - 1);
      break;
    case 'ArrowRight':
      // In tree order a step's first child comes right after it.
      if (rects.value[index + 1]?.depth === rect.depth + 1) moveTo(index + 1);
      break;
    case 'ArrowLeft':
      for (let i = index - 1; i >= 0; i--)
        if (rects.value[i]?.depth === rect.depth - 1) {
          moveTo(i);
          break;
        }
      break;
    case 'Enter':
    case ' ':
      choose(rect);
      break;
    default:
      return;
  }
  event.preventDefault();
}
</script>

<template>
  <div ref="box" class="min-h-0 flex-1 overflow-auto p-2">
    <svg
      role="tree"
      tabindex="0"
      :width="width"
      :height="height"
      :viewBox="`0 0 ${width} ${height}`"
      class="focus-visible:ring-ring block text-[11px] outline-none focus-visible:ring-1"
      :aria-label="t('query.plan.flame.label')"
      :aria-activedescendant="cursorRect ? rectId(cursorRect.id) : undefined"
      data-testid="query.plan.flame"
      @keydown="onKeydown"
    >
      <g
        v-for="(rect, index) in rects"
        :id="rectId(rect.id)"
        :key="rect.id"
        role="treeitem"
        :aria-level="rect.depth + 1"
        :aria-selected="rect.node ? selected === rect.id : undefined"
        :aria-label="label(rect)"
        :data-highlighted="highlighted.has(rect.id) ? 'true' : undefined"
        :data-testid="`query.plan.flame.${rect.id}`"
        :transform="`translate(${rect.x} ${rect.y})`"
        class="cursor-default"
        @click="choose(rect)"
      >
        <title>{{ label(rect) }}</title>
        <rect
          :width="Math.max(rect.w - 1, 0.5)"
          :height="FLAME_ROW - 2"
          rx="2"
          :class="[fill(rect), index === cursorIndex ? 'stroke-ring [stroke-width:2]' : '']"
        />
        <text x="4" y="14" class="fill-text pointer-events-none" translate="no">{{ text(rect) }}</text>
      </g>
    </svg>
  </div>
</template>
