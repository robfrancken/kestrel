<script setup lang="ts">
import type { ObjectRef, PrincipalRef } from '@suite/contracts';
import { CommonButton, CommonLabel, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef, useId, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { visibleControls } from '#app/shared/controls';
import { useSidebarRowHeight } from '#app/shared/row-height';
import { accountLabel, targetLabel } from '../composables/format';
import {
  cellState,
  type CellState,
  type MatrixCell,
  type MatrixContext,
  type MatrixRow,
} from '../composables/matrix';
import type { MatrixMode } from '../composables/tab';

// The privileges matrix (WP 5.11 plan §2.9): a virtualised WAI-ARIA grid, a row per scope or object (by account) or
// per account (by object), its cells the privileges that row's level has. Each cell says its state in a symbol and in
// words, never colour alone. Focus stays on the grid and aria-activedescendant names the current cell: arrows, Home
// and End, Mod+Home and Mod+End, Page Up/Down move it; Space toggles it (or the selection: every cell granted, or all
// revoked when all are); Shift+Space toggles the grant option; Shift+arrows extend the selection and Mod+A selects every
// cell; Enter on a row header shows that object by account, or picks that account; Escape clears the selection, then
// hands focus back to the account list.

const props = defineProps<{
  rows: MatrixRow[];
  ctx: MatrixContext;
  mode: MatrixMode;
  databases: string[];
  schemas: string[];
  database: string | null;
  schema: string | null;
  /** By object: what the rows are about. */
  objectLabel: string | null;
  canChange: boolean;
  mac: boolean;
}>();
const emit = defineEmits<{
  toggle: [cells: MatrixCell[]];
  option: [cell: MatrixCell];
  database: [name: string];
  schema: [name: string];
  byAccount: [];
  openObject: [ref: ObjectRef];
  selectAccount: [ref: PrincipalRef];
  escape: [];
}>();
const { t } = useI18n();
const prefix = useId();
const rowHeight = useSidebarRowHeight();

const active = shallowRef({ row: 0, col: 0 });
const selection = shallowRef<ReadonlySet<string>>(new Set());
const cellId = (row: number, col: number): string => `${prefix}-r${row}-c${col}`;
const keyOf = (row: number, col: number): string => `${row}:${col}`;

watch(
  () => props.rows,
  () => {
    selection.value = new Set();
    const row = Math.min(active.value.row, Math.max(0, props.rows.length - 1));
    active.value = { row, col: Math.min(active.value.col, (props.rows[row]?.privileges.length ?? 1) - 1) };
  },
);

const scroller = useTemplateRef<HTMLElement>('scroller');
const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: props.rows.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value * 1.8,
    overscan: 10,
    initialRect: { width: 800, height: 400 },
  })),
);
watch(rowHeight, () => virtualizer.value.measure());

const SYMBOLS: Record<CellState, string> = {
  none: '',
  granted: '✓',
  grantable: '✓+',
  inherited: '(✓)',
  stagedGrant: '+',
  stagedRevoke: '−',
};

const stateOf = (row: MatrixRow, privilege: string) => cellState(row, privilege, props.ctx);
const describe = (row: MatrixRow, privilege: string): string => {
  const { state, via } = stateOf(row, privilege);
  return t(`users.cell.${state}`, { via: via === null ? '' : accountLabel({ name: via }) });
};

/** An account row names the account, an object row the object alone (its schema is the scope), the rest their target. */
function labelOf(row: MatrixRow): string {
  if (row.label.kind === 'account') return accountLabel(row.label.principal);
  if (row.label.kind === 'object') return visibleControls(row.label.name);
  return targetLabel(row.target, t);
}

const nothingDirect = computed(
  () =>
    props.mode === 'byAccount' &&
    props.rows.length > 0 &&
    props.rows.every((row) =>
      row.privileges.every((privilege) => !['granted', 'grantable'].includes(stateOf(row, privilege).state)),
    ),
);

function cellAt(row: number, col: number): MatrixCell | null {
  const found = props.rows[row];
  const privilege = found?.privileges[col];
  return found && privilege !== undefined ? { row: found, privilege } : null;
}

function moveTo(row: number, col: number, extend: boolean): void {
  const r = Math.max(0, Math.min(props.rows.length - 1, row));
  const c = Math.max(-1, Math.min((props.rows[r]?.privileges.length ?? 1) - 1, col));
  if (extend && c >= 0) {
    const next = new Set(selection.value);
    if (active.value.col >= 0) next.add(keyOf(active.value.row, active.value.col));
    next.add(keyOf(r, c));
    selection.value = next;
  } else if (!extend) selection.value = new Set();
  active.value = { row: r, col: c };
  virtualizer.value.scrollToIndex(r, { align: 'auto' });
}

function selectedCells(): MatrixCell[] {
  const keys = selection.value.size > 0 ? [...selection.value] : [keyOf(active.value.row, active.value.col)];
  return keys.flatMap((key) => {
    const [row = -1, col = -1] = key.split(':').map(Number);
    const cell = cellAt(row, col);
    return cell ? [cell] : [];
  });
}

function onEnter(): void {
  const row = props.rows[active.value.row];
  if (!row || active.value.col !== -1) return;
  if (row.label.kind === 'account') emit('selectAccount', row.label.principal);
  else if (row.target.kind === 'object') emit('openObject', row.target.ref);
}

function onKeydown(event: KeyboardEvent): void {
  const mod = props.mac ? event.metaKey : event.ctrlKey;
  const { row, col } = active.value;
  const page = Math.max(1, Math.floor((scroller.value?.clientHeight ?? 400) / (rowHeight.value * 1.8)));
  const last = (props.rows[row]?.privileges.length ?? 1) - 1;
  switch (event.key) {
    case 'ArrowRight':
      moveTo(row, col + 1, event.shiftKey);
      break;
    case 'ArrowLeft':
      moveTo(row, col - 1, event.shiftKey);
      break;
    case 'ArrowDown':
      moveTo(row + 1, col, event.shiftKey);
      break;
    case 'ArrowUp':
      moveTo(row - 1, col, event.shiftKey);
      break;
    case 'PageDown':
      moveTo(row + page, col, false);
      break;
    case 'PageUp':
      moveTo(row - page, col, false);
      break;
    case 'Home':
      moveTo(mod ? 0 : row, mod ? col : -1, false);
      break;
    case 'End':
      moveTo(mod ? props.rows.length - 1 : row, mod ? col : last, false);
      break;
    case ' ': {
      if (!props.canChange) return;
      const cell = cellAt(row, col);
      if (event.shiftKey && cell) emit('option', cell);
      else if (!event.shiftKey) emit('toggle', selectedCells());
      break;
    }
    case 'Enter':
      onEnter();
      break;
    case 'Escape':
      if (selection.value.size > 0) selection.value = new Set();
      else emit('escape');
      break;
    case 'a':
    case 'A':
      if (!mod) return;
      selection.value = new Set(
        props.rows.flatMap((found, r) => found.privileges.map((_, c) => keyOf(r, c))),
      );
      break;
    default:
      return;
  }
  event.preventDefault();
  event.stopPropagation();
}

function onCell(row: number, col: number, event: MouseEvent): void {
  active.value = { row, col };
  if (event.shiftKey) {
    moveTo(row, col, true);
    return;
  }
  selection.value = new Set();
  const cell = cellAt(row, col);
  if (cell && props.canChange) emit('toggle', [cell]);
}

const activeId = computed(() =>
  props.rows.length === 0 ? undefined : cellId(active.value.row, active.value.col),
);
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col gap-2" data-testid="users.matrix">
    <div class="flex flex-wrap items-center gap-2">
      <template v-if="mode === 'byAccount'">
        <CommonLabel :for="`${prefix}-database`" class="text-text-2 text-xs">{{
          t('users.matrix.database')
        }}</CommonLabel>
        <CommonNativeSelect
          :id="`${prefix}-database`"
          :model-value="database ?? ''"
          class="h-8 w-44 py-1"
          data-testid="users.matrix.database"
          @change="(event: Event) => emit('database', (event.target as HTMLSelectElement).value)"
        >
          <CommonNativeSelectOption v-for="name in databases" :key="name" :value="name">{{
            visibleControls(name)
          }}</CommonNativeSelectOption>
        </CommonNativeSelect>
        <template v-if="schemas.length > 0">
          <CommonLabel :for="`${prefix}-schema`" class="text-text-2 text-xs">{{
            t('users.matrix.schema')
          }}</CommonLabel>
          <CommonNativeSelect
            :id="`${prefix}-schema`"
            :model-value="schema ?? ''"
            class="h-8 w-44 py-1"
            data-testid="users.matrix.schema"
            @change="(event: Event) => emit('schema', (event.target as HTMLSelectElement).value)"
          >
            <CommonNativeSelectOption v-for="name in schemas" :key="name" :value="name">{{
              visibleControls(name)
            }}</CommonNativeSelectOption>
          </CommonNativeSelect>
        </template>
      </template>
      <template v-else>
        <span class="text-sm" data-testid="users.matrix.object">{{
          t('users.matrix.byObject', { object: objectLabel ?? '' })
        }}</span>
        <CommonButton
          size="sm"
          variant="outline"
          data-testid="users.matrix.mode"
          @click="emit('byAccount')"
          >{{ t('users.matrix.backToAccount') }}</CommonButton
        >
      </template>
      <span class="text-text-3 ml-auto text-xs">{{ t('users.matrix.legend') }}</span>
    </div>
    <p v-if="nothingDirect" class="text-text-2 text-xs" role="note" data-testid="users.matrix.nothingDirect">
      {{ t('users.matrix.nothingDirect') }}
    </p>
    <EmptyState
      v-if="rows.length === 0"
      :title="mode === 'byAccount' ? t('users.empty.noObjects') : t('users.empty.noAccounts')"
    />
    <div
      v-else
      ref="scroller"
      role="grid"
      tabindex="0"
      class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto rounded-md outline-none focus-visible:ring-2"
      :aria-label="t('users.matrix.label')"
      :aria-rowcount="rows.length"
      :aria-multiselectable="true"
      :aria-activedescendant="activeId"
      data-testid="users.matrix.grid"
      @keydown="onKeydown"
    >
      <div class="relative w-full" :style="{ height: `${virtualizer.getTotalSize()}px` }">
        <div
          v-for="item in virtualizer.getVirtualItems()"
          :key="String(item.key)"
          role="row"
          :aria-rowindex="item.index + 1"
          class="border-line absolute inset-x-0 flex items-center gap-2 border-b px-2"
          :style="{ height: `${item.size}px`, transform: `translateY(${item.start}px)` }"
        >
          <span
            :id="cellId(item.index, -1)"
            role="rowheader"
            class="w-56 shrink-0 truncate text-sm"
            :class="active.row === item.index && active.col === -1 ? 'ring-ring rounded ring-2' : ''"
            dir="ltr"
            style="unicode-bidi: isolate"
            :data-object="rows[item.index]!.key"
            data-testid="users.matrix.rowHeader"
            @click="active = { row: item.index, col: -1 }"
            @dblclick="onEnter"
            >{{ labelOf(rows[item.index]!) }}</span
          >
          <span class="flex flex-wrap gap-1">
            <span
              v-for="(privilege, col) in rows[item.index]!.privileges"
              :id="cellId(item.index, col)"
              :key="privilege"
              role="gridcell"
              :aria-selected="selection.has(keyOf(item.index, col))"
              :aria-label="`${privilege}: ${describe(rows[item.index]!, privilege)}`"
              :title="describe(rows[item.index]!, privilege)"
              class="border-line inline-flex cursor-default items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[11px]"
              :class="[
                active.row === item.index && active.col === col ? 'ring-ring ring-2' : '',
                selection.has(keyOf(item.index, col)) ? 'bg-accent-soft' : '',
                ['granted', 'grantable'].includes(stateOf(rows[item.index]!, privilege).state)
                  ? 'text-text-1'
                  : 'text-text-3',
              ]"
              :data-object="rows[item.index]!.key"
              :data-privilege="privilege"
              :data-state="stateOf(rows[item.index]!, privilege).state"
              data-testid="users.matrix.cell"
              @click="(event: MouseEvent) => onCell(item.index, col, event)"
              >{{ privilege
              }}<span aria-hidden="true" class="font-sans">{{
                SYMBOLS[stateOf(rows[item.index]!, privilege).state]
              }}</span></span
            >
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
