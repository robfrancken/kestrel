<script setup lang="ts">
import {
  CommonButton,
  CommonDropdownMenu,
  CommonDropdownMenuContent,
  CommonDropdownMenuItem,
  CommonDropdownMenuTrigger,
} from '@suite/ui-kit';
import { Map as MapIcon } from '@lucide/vue';
import { useElementSize } from '@vueuse/core';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  useId,
  useTemplateRef,
  watch,
} from 'vue';
import { useI18n } from 'vue-i18n';

import { plain } from '#app/shell/stores/workspace';
import { useShell } from '#app/shell/use-shell';
import { shown, tableLabel, testKey } from '../composables/labels';
import type { DiagramSession } from '../composables/session';
import type { DiagramTable } from '../model/model';
import { anchorRow, edgeGeometry, endMarks } from '../view/edges';
import { nearest, relations, type Direction } from '../view/navigation';
import {
  centerOn,
  fitView,
  grown,
  intersects,
  visibleWorld,
  zoomAt,
  ZOOM_STEP,
  type View,
} from '../view/viewport';
import DiagramMinimap from './DiagramMinimap.vue';
import DiagramNode from './DiagramNode.vue';

// The diagram (WP 5.8 plan §2.5, §2.7): one SVG drawn from the template, never from markup, so the server's names stay
// text. Only what is in view (plus a quarter on each side) is drawn, and less of it when zoomed out. One tab stop:
// aria-activedescendant names the focused table, the arrows move between tables, Alt+arrows follow keys, Shift+arrows
// move the table, Enter opens its data and Shift+Enter its structure. A pointer drags tables and pans; Mod+wheel or a
// pinch zooms at the pointer.
const props = defineProps<{ session: DiagramSession }>();
const { t } = useI18n();
const shell = useShell();
const prefix = useId();

const host = useTemplateRef<HTMLElement>('host');
// Before the first measurement (and where nothing is laid out), a usual size.
const { width, height } = useElementSize(host, { width: 1200, height: 800 });
const size = computed(() => ({ width: Math.max(width.value, 1), height: Math.max(height.value, 1) }));

const model = computed(() => props.session.model.value);
const layout = computed(() => props.session.layout.value);
const compact = computed(() => props.session.payload.value.compact);
const focused = computed(() => props.session.focused.value);
const view = shallowRef<View>({ x: 0, y: 0, k: 1 });
/**
 * Whether the minimap shows: the user's choice, else shown unless the canvas is less than twice the minimap's 180 × 120
 * either way, where it would cover too much of the diagram.
 */
const minimapChoice = shallowRef<boolean | null>(null);
const minimap = computed(() => minimapChoice.value ?? (width.value >= 360 && height.value >= 240));
const hovered = shallowRef<string | null>(null);
const message = shallowRef('');
/** The table being dragged and where it is, until it's dropped. */
const drag = shallowRef<{ key: string; x: number; y: number } | null>(null);

const detail = computed(() => (view.value.k >= 0.5 ? 'full' : view.value.k >= 0.2 ? 'header' : 'box'));
const tables = computed(() => new Map((model.value?.tables ?? []).map((table) => [table.key, table])));
const indexOf = computed(() => new Map((model.value?.tables ?? []).map((table, i) => [table.key, i])));
const domId = (key: string): string => `${prefix}-n${indexOf.value.get(key) ?? 0}`;

/** Where each table is drawn: its laid-out box, or where the pointer drags it. */
function boxOf(key: string) {
  const box = layout.value?.boxes.get(key);
  const moving = drag.value;
  return box && moving?.key === key ? { ...box, x: moving.x, y: moving.y } : box;
}

/** The tables in view, the focused one always among them so focus never goes. */
const visible = computed<DiagramTable[]>(() => {
  const placed = layout.value;
  if (!placed) return [];
  const area = grown(visibleWorld(view.value, size.value), 0.25);
  return (model.value?.tables ?? []).filter((table) => {
    const box = boxOf(table.key);
    return box !== undefined && (table.key === focused.value || intersects(area, box));
  });
});

/** The focused table, else the hovered one: its edges and the tables they reach are highlighted. */
const active = computed(() => focused.value ?? hovered.value);
const lit = computed(() => {
  const at = active.value;
  const current = model.value;
  if (!at || !current) return new Set<string>();
  return new Set([at, ...relations(current, at).map((r) => r.other)]);
});

const edges = computed(() => {
  const current = model.value;
  if (!current || !layout.value) return [];
  const area = grown(visibleWorld(view.value, size.value), 0.25);
  const rows = detail.value === 'full';
  return current.edges.flatMap((edge) => {
    const from = boxOf(edge.from.key);
    const to = boxOf(edge.to.key);
    const fromTable = tables.value.get(edge.from.key);
    const toTable = tables.value.get(edge.to.key);
    if (!from || !to || !fromTable || !toTable) return [];
    const span = {
      x: Math.min(from.x, to.x),
      y: Math.min(from.y, to.y),
      width: Math.max(from.x + from.width, to.x + to.width) - Math.min(from.x, to.x),
      height: Math.max(from.y + from.height, to.y + to.height) - Math.min(from.y, to.y),
    };
    if (!intersects(area, span)) return [];
    const g = edgeGeometry(
      from,
      rows ? anchorRow(fromTable, edge.from.columns[0], compact.value) : null,
      to,
      rows ? anchorRow(toTable, edge.to.columns[0], compact.value) : null,
      edge.self,
    );
    const child = endMarks(g.start, g.startSide, { many: edge.many, optional: false });
    const parent = endMarks(g.end, g.endSide, { many: false, optional: edge.optional });
    return [
      {
        edge,
        d: g.d,
        marks: `${child.lines}${parent.lines}`,
        circle: parent.circle,
        lit: edge.from.key === active.value || edge.to.key === active.value,
        testId: `erDiagram.edge.${testKey(fromTable)}.${edge.name}`,
      },
    ];
  });
});

/** What a screen reader hears for a table: its name, its columns and its keys. */
function labelOf(table: DiagramTable): string {
  const current = model.value;
  const parts = [
    tableLabel(table),
    t('erDiagram.node.columns', { n: table.columns.length }, table.columns.length),
  ];
  if (current) {
    const linked = relations(current, table.key);
    const name = (key: string) => {
      const other = tables.value.get(key);
      return other ? tableLabel(other) : '';
    };
    const out = linked.filter((r) => r.direction === 'out').map((r) => name(r.other));
    const into = linked.filter((r) => r.direction === 'in').map((r) => name(r.other));
    if (out.length > 0) parts.push(t('erDiagram.node.references', { names: [...new Set(out)].join(', ') }));
    if (into.length > 0)
      parts.push(t('erDiagram.node.referencedBy', { names: [...new Set(into)].join(', ') }));
  }
  if (table.stub) parts.push(noteOf(table) ?? '');
  return parts.filter((p) => p !== '').join(', ');
}

function noteOf(table: DiagramTable): string | null {
  if (!table.stub) return null;
  const p = props.session.payload.value;
  const here = table.ref.database === p.database && table.ref.schema === p.schema;
  return t(here ? 'erDiagram.node.notLoaded' : 'erDiagram.node.elsewhere');
}

const canvasLabel = computed(() => {
  const p = props.session.payload.value;
  const n = model.value?.tables.length ?? 0;
  return t('erDiagram.canvas.label', { scope: shown(p.schema ?? p.database ?? ''), n }, n);
});

// The view: fitted when a new diagram arrives, offered to the commands, and its zoom shown in the toolbar.
/** Fit again when the canvas is measured, until the user moves the view: the first fit may come before that. */
let autoFit = true;
function fit(): void {
  autoFit = true;
  const placed = layout.value;
  if (!placed) return;
  const b = placed.bounds;
  const fitted = fitView(b, size.value, 24);
  view.value = { k: fitted.k, x: fitted.x - b.x * fitted.k, y: fitted.y - b.y * fitted.k };
}
function zoomBy(factor: number): void {
  autoFit = false;
  view.value = zoomAt(view.value, factor, { x: size.value.width / 2, y: size.value.height / 2 });
}
function reveal(key: string): void {
  const box = boxOf(key);
  if (!box) return;
  const world = visibleWorld(view.value, size.value);
  const inView =
    box.x >= world.x &&
    box.y >= world.y &&
    box.x + box.width <= world.x + world.width &&
    box.y + box.height <= world.y + world.height;
  if (inView) return;
  autoFit = false;
  view.value = centerOn(view.value, box, size.value);
}
watch(view, (v) => props.session.setZoom(v.k), { immediate: true });
watch(size, () => autoFit && fit());
watch(
  () => props.session.model.value,
  async (current) => {
    if (!current) return;
    await nextTick();
    fit();
    // ERD-1's budget is measured to here: the first frame with the laid-out diagram.
    requestAnimationFrame(() => performance.mark('erDiagram.ready'));
  },
  { immediate: true },
);

const svg = useTemplateRef<SVGSVGElement>('svg');
onMounted(() => {
  props.session.attachView({
    fit,
    zoomBy,
    actualSize: () => zoomBy(1 / view.value.k),
    reveal: (key) => {
      props.session.focus(key);
      reveal(key);
      svg.value?.focus();
    },
    area: () => visibleWorld(view.value, size.value),
  });
});
onBeforeUnmount(() => props.session.attachView(null));

// Keyboard.
function focusOn(key: string | null): void {
  if (key === null) return;
  props.session.focus(key);
  reveal(key);
}

/** Alt+arrows: the next or previous of the focused table's relations, said aloud. */
let relationAt = -1;
watch(focused, () => (relationAt = -1));
function followRelation(step: 1 | -1): void {
  const current = model.value;
  const at = focused.value;
  if (!current || !at) return;
  const linked = relations(current, at);
  if (linked.length === 0) return;
  relationAt = (relationAt + step + linked.length) % linked.length;
  const relation = linked[relationAt];
  if (!relation) return;
  const name = (key: string) => {
    const table = tables.value.get(key);
    return table ? tableLabel(table) : '';
  };
  const columns = relation.edge.from.columns
    .map((c, i) => `${shown(c)} → ${shown(relation.edge.to.columns[i] ?? '')}`)
    .join(', ');
  message.value = t(
    relation.direction === 'out' ? 'erDiagram.announce.relation' : 'erDiagram.announce.relationIn',
    {
      from: name(at),
      to: name(relation.other),
      columns,
    },
  );
  props.session.focus(relation.other);
  reveal(relation.other);
  relationAt = -1;
}

function open(
  command: 'tableBrowser.open' | 'structure.open',
  key: string | null | undefined = focused.value,
): void {
  const table = key ? tables.value.get(key) : undefined;
  if (table && shell.commands.exists(command))
    void shell.commands.execute(command, { ref: plain(table.ref) });
}

const ARROWS: Record<string, Direction> = {
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
};
const NUDGE: Record<Direction, [number, number]> = {
  up: [0, -1],
  down: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

function onKeydown(event: KeyboardEvent): void {
  const current = model.value;
  if (!current || current.tables.length === 0) return;
  const at = focused.value;
  const direction = ARROWS[event.key];
  const mod = event.metaKey || event.ctrlKey;
  if (direction && event.shiftKey && at) {
    const box = boxOf(at);
    const step = mod ? 64 : 16;
    const [dx, dy] = NUDGE[direction];
    if (box) {
      props.session.move(at, box.x + dx * step, box.y + dy * step);
      const table = tables.value.get(at);
      if (table) message.value = t('erDiagram.announce.moved', { name: tableLabel(table) });
    }
  } else if (direction && event.altKey) {
    if (direction === 'right' || direction === 'left') followRelation(direction === 'right' ? 1 : -1);
  } else if (direction) {
    const boxes = layout.value?.boxes;
    focusOn(at === null || !boxes ? (current.tables[0]?.key ?? null) : (nearest(boxes, at, direction) ?? at));
  } else if (event.key === 'Home') focusOn(current.tables[0]?.key ?? null);
  else if (event.key === 'End') focusOn(current.tables.at(-1)?.key ?? null);
  else if (event.key === 'Enter') open(event.shiftKey ? 'structure.open' : 'tableBrowser.open');
  else if ((event.key === 'r' || event.key === 'R') && !mod) showRelated();
  else if (event.key === 'Escape' && props.session.payload.value.mode === 'related')
    void props.session.showSchema();
  else if ((event.key === '+' || event.key === '=') && !mod) zoomBy(ZOOM_STEP);
  else if (event.key === '-' && !mod) zoomBy(1 / ZOOM_STEP);
  else if (event.key === '0' && !mod) fit();
  else if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') openMenu(at);
  else return;
  event.preventDefault();
}

// Pointer: drag a table past 3 px, pan on the background, click to focus, double-click to open.
let pointer: {
  id: number;
  key: string | null;
  startX: number;
  startY: number;
  view: View;
  box: { x: number; y: number } | null;
  moved: boolean;
} | null = null;
const keyAt = (target: EventTarget | null): string | null =>
  target instanceof Element ? (target.closest('[data-key]')?.getAttribute('data-key') ?? null) : null;

function onPointerdown(event: PointerEvent): void {
  if (event.button !== 0) return;
  const key = keyAt(event.target);
  const box = key ? boxOf(key) : undefined;
  pointer = {
    id: event.pointerId,
    key,
    startX: event.clientX,
    startY: event.clientY,
    view: view.value,
    box: box ? { x: box.x, y: box.y } : null,
    moved: false,
  };
  svg.value?.setPointerCapture?.(event.pointerId);
}
function onPointermove(event: PointerEvent): void {
  if (pointer?.id !== event.pointerId) {
    hovered.value = keyAt(event.target);
    return;
  }
  const dx = event.clientX - pointer.startX;
  const dy = event.clientY - pointer.startY;
  if (!pointer.moved && Math.hypot(dx, dy) < 3) return;
  pointer.moved = true;
  if (pointer.key && pointer.box) {
    const k = view.value.k;
    drag.value = { key: pointer.key, x: pointer.box.x + dx / k, y: pointer.box.y + dy / k };
  } else {
    autoFit = false;
    view.value = { ...pointer.view, x: pointer.view.x + dx, y: pointer.view.y + dy };
  }
}
function onPointerup(event: PointerEvent): void {
  if (pointer?.id !== event.pointerId) return;
  const done = pointer;
  pointer = null;
  const moving = drag.value;
  drag.value = null;
  if (moving) props.session.move(moving.key, moving.x, moving.y);
  else if (!done.moved && done.key) props.session.focus(done.key);
}
function onWheel(event: WheelEvent): void {
  event.preventDefault();
  autoFit = false;
  if (event.ctrlKey || event.metaKey) {
    const rect = svg.value?.getBoundingClientRect();
    const at = { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) };
    view.value = zoomAt(view.value, Math.exp(-event.deltaY * 0.01), at);
  } else view.value = { ...view.value, x: view.value.x - event.deltaX, y: view.value.y - event.deltaY };
}
function centerAt(point: { x: number; y: number }): void {
  autoFit = false;
  view.value = centerOn(view.value, { ...point, width: 0, height: 0 }, size.value);
}

// The table's menu, from the context-menu key, Shift+F10 or a right click, anchored at the table.
const menu = shallowRef<{ key: string; x: number; y: number } | null>(null);
function openMenu(key: string | null, at?: { x: number; y: number }): void {
  const box = key ? boxOf(key) : undefined;
  if (!key || !box) return;
  props.session.focus(key);
  const v = view.value;
  menu.value = { key, x: at?.x ?? box.x * v.k + v.x + 12, y: at?.y ?? box.y * v.k + v.y + 12 };
}
function onContextmenu(event: MouseEvent): void {
  const key = keyAt(event.target);
  if (!key) return;
  event.preventDefault();
  const rect = svg.value?.getBoundingClientRect();
  openMenu(key, { x: event.clientX - (rect?.left ?? 0), y: event.clientY - (rect?.top ?? 0) });
}
function showRelated(): void {
  void shell.commands.execute('erDiagram.showRelated');
}
async function copyName(): Promise<void> {
  const table = menu.value ? tables.value.get(menu.value.key) : undefined;
  if (table) await shell.platform.clipboard.writeText(table.ref.name).catch(() => undefined);
}
</script>

<template>
  <div ref="host" class="relative h-full min-h-0 w-full overflow-hidden">
    <svg
      ref="svg"
      role="application"
      tabindex="0"
      :aria-roledescription="t('erDiagram.canvas.roledescription')"
      :aria-label="canvasLabel"
      :aria-activedescendant="focused && tables.has(focused) ? domId(focused) : undefined"
      :data-layout-runner="layout?.runner"
      :data-zoom="view.k.toFixed(3)"
      class="focus-visible:ring-ring block h-full w-full touch-none font-mono text-[12px] outline-none select-none focus-visible:ring-2"
      data-testid="erDiagram.canvas"
      @keydown="onKeydown"
      @pointerdown="onPointerdown"
      @pointermove="onPointermove"
      @pointerup="onPointerup"
      @pointercancel="onPointerup"
      @pointerleave="hovered = null"
      @wheel="onWheel"
      @dblclick="(e: MouseEvent) => open('tableBrowser.open', keyAt(e.target))"
      @contextmenu="onContextmenu"
    >
      <g :transform="`translate(${view.x} ${view.y}) scale(${view.k})`">
        <g aria-hidden="true">
          <g v-for="line in edges" :key="line.edge.id" :data-testid="line.testId">
            <path
              :d="line.d"
              vector-effect="non-scaling-stroke"
              class="fill-none"
              :class="line.lit ? 'stroke-accent-strong [stroke-width:2]' : 'stroke-line-strong'"
            />
            <path
              :d="line.marks"
              vector-effect="non-scaling-stroke"
              class="fill-none"
              :class="line.lit ? 'stroke-accent-strong [stroke-width:2]' : 'stroke-line-strong'"
            />
            <circle
              v-if="line.circle"
              :cx="line.circle.cx"
              :cy="line.circle.cy"
              :r="line.circle.r"
              class="fill-background"
              :class="line.lit ? 'stroke-accent-strong' : 'stroke-line-strong'"
            />
          </g>
        </g>
        <DiagramNode
          v-for="table in visible"
          :key="table.key"
          :table="table"
          :box="boxOf(table.key) ?? { x: 0, y: 0, width: 0, height: 0 }"
          :detail="detail"
          :compact="compact"
          :focused="table.key === focused"
          :highlighted="lit.has(table.key)"
          :dom-id="domId(table.key)"
          :label="labelOf(table)"
          :note="noteOf(table)"
          @pointerenter="hovered = table.key"
        />
      </g>
    </svg>
    <!-- The minimap, its toggle and the zoom controls the tab passes in, in the canvas's corner. -->
    <div class="absolute right-2 bottom-2 flex flex-col items-end gap-1">
      <DiagramMinimap
        v-if="minimap && layout"
        :layout="layout"
        :view="view"
        :size="size"
        @center="centerAt"
      />
      <CommonButton
        variant="outline"
        size="icon-sm"
        :aria-label="t(minimap ? 'erDiagram.minimap.hide' : 'erDiagram.minimap.show')"
        :title="t(minimap ? 'erDiagram.minimap.hide' : 'erDiagram.minimap.show')"
        :aria-pressed="minimap"
        data-testid="erDiagram.minimap.toggle"
        @click="minimapChoice = !minimap"
      >
        <MapIcon class="size-3.5" />
      </CommonButton>
      <slot name="controls" />
    </div>
    <CommonDropdownMenu :open="menu !== null" @update:open="(open: boolean) => !open && (menu = null)">
      <CommonDropdownMenuTrigger as-child>
        <span
          class="pointer-events-none absolute size-px"
          :style="{ left: `${menu?.x ?? 0}px`, top: `${menu?.y ?? 0}px` }"
          aria-hidden="true"
        />
      </CommonDropdownMenuTrigger>
      <CommonDropdownMenuContent align="start" data-testid="erDiagram.menu">
        <CommonDropdownMenuItem
          data-testid="erDiagram.menu.openData"
          @select="open('tableBrowser.open', menu?.key)"
        >
          {{ t('erDiagram.menu.openData') }}
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem
          data-testid="erDiagram.menu.openStructure"
          @select="open('structure.open', menu?.key)"
        >
          {{ t('erDiagram.menu.openStructure') }}
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem data-testid="erDiagram.menu.showRelated" @select="showRelated()">
          {{ t('erDiagram.menu.showRelated') }}
        </CommonDropdownMenuItem>
        <CommonDropdownMenuItem data-testid="erDiagram.menu.copyName" @select="copyName()">
          {{ t('erDiagram.menu.copyName') }}
        </CommonDropdownMenuItem>
      </CommonDropdownMenuContent>
    </CommonDropdownMenu>
    <p class="sr-only" role="status" aria-live="polite" data-testid="erDiagram.announce">{{ message }}</p>
  </div>
</template>
