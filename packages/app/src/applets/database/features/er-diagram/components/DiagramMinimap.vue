<script setup lang="ts">
import { computed, shallowRef } from 'vue';

import type { DiagramLayout } from '../composables/session';
import { visibleWorld, type Size, type View } from '../view/viewport';

// The minimap (WP 5.8 plan §2.5): every table as one path of rectangles, and the part on screen. Dragging in it moves
// the view. It is hidden from assistive technology: the keyboard has Fit and the zoom keys instead.
const props = defineProps<{ layout: DiagramLayout; view: View; size: Size }>();
const emit = defineEmits<{ center: [{ x: number; y: number }] }>();

const WIDTH = 180;
const HEIGHT = 120;
const INSET = 4;

const scale = computed(() => {
  const b = props.layout.bounds;
  const s = Math.min(
    (WIDTH - 2 * INSET) / Math.max(b.width, 1),
    (HEIGHT - 2 * INSET) / Math.max(b.height, 1),
  );
  return { s, ox: (WIDTH - b.width * s) / 2, oy: (HEIGHT - b.height * s) / 2 };
});
const mini = (x: number, y: number) => ({
  x: (x - props.layout.bounds.x) * scale.value.s + scale.value.ox,
  y: (y - props.layout.bounds.y) * scale.value.s + scale.value.oy,
});
const tables = computed(() => {
  const { s } = scale.value;
  let d = '';
  for (const box of props.layout.boxes.values()) {
    const p = mini(box.x, box.y);
    d += `M${p.x.toFixed(1)} ${p.y.toFixed(1)}h${(box.width * s).toFixed(1)}v${(box.height * s).toFixed(1)}h${(-box.width * s).toFixed(1)}Z`;
  }
  return d;
});
const frame = computed(() => {
  const world = visibleWorld(props.view, props.size);
  const p = mini(world.x, world.y);
  return { x: p.x, y: p.y, width: world.width * scale.value.s, height: world.height * scale.value.s };
});

const dragging = shallowRef(false);
function centerAt(event: PointerEvent): void {
  const rect = (event.currentTarget as SVGSVGElement).getBoundingClientRect();
  const { s, ox, oy } = scale.value;
  emit('center', {
    x: (event.clientX - rect.left - ox) / s + props.layout.bounds.x,
    y: (event.clientY - rect.top - oy) / s + props.layout.bounds.y,
  });
}
function down(event: PointerEvent): void {
  dragging.value = true;
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
  centerAt(event);
}
</script>

<template>
  <svg
    :width="WIDTH"
    :height="HEIGHT"
    aria-hidden="true"
    class="bg-surface-1 border-line block rounded border"
    data-testid="erDiagram.minimap"
    @pointerdown.stop="down"
    @pointermove.stop="(e: PointerEvent) => dragging && centerAt(e)"
    @pointerup.stop="dragging = false"
  >
    <path :d="tables" class="fill-text-3 opacity-50" />
    <rect
      :x="frame.x"
      :y="frame.y"
      :width="Math.max(frame.width, 2)"
      :height="Math.max(frame.height, 2)"
      class="stroke-ring fill-none [stroke-width:1.5]"
    />
  </svg>
</template>
