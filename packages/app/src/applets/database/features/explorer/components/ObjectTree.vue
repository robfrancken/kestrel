<script setup lang="ts">
import { toSuiteError, type ObjectRef } from '@suite/contracts';
import {
  CommonContextMenu,
  CommonContextMenuContent,
  CommonContextMenuItem,
  CommonContextMenuSeparator,
  CommonContextMenuTrigger,
} from '@suite/ui-kit';
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, nextTick, onMounted, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { takeFocusIfLost } from '#app/shared/focus';
import { useSidebarRowHeight } from '#app/shared/row-height';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { objectMenu } from '../composables/menu';
import { substringMatcher } from '../composables/filter';
import { buildRows, defaultAction, groupKinds, moreLabel, type TreeRow } from '../composables/tree-model';
import { createTypeahead } from '../composables/typeahead';
import { useExplorerStore } from '../stores/explorer';
import TreeNode from './TreeNode.vue';

// The object tree (WP 2.1 item 2): a virtualized WAI-ARIA tree. Focus stays on the tree element and
// aria-activedescendant names the current row; arrows, Home/End, Enter and type-ahead work as the pattern says. Opening
// a database from the list replaces the list, so the tree takes focus when it shows and nothing holds focus.
const store = useExplorerStore();
const shell = useShell();
const i18n = useI18n();
const { t } = i18n;
const internal = useShellInternal();

const scroller = shallowRef<HTMLElement | null>(null);
const rowHeight = useSidebarRowHeight();
onMounted(() => takeFocusIfLost(scroller.value));

const rows = computed<TreeRow[]>(() =>
  buildRows({
    scopes: store.scopes,
    objects: store.objects,
    loading: store.loading,
    errors: store.errors,
    isOpen: (id, fallback) => store.open.get(id) ?? fallback,
    kinds: groupKinds(store.capabilities?.objectKinds ?? []),
    match: substringMatcher(store.filter),
    extra: store.searchHits,
  }),
);
/** One schema or database, so no scope rows: its kinds draw as headings over flat rows (UI design pass v2, NebTable). */
const flat = computed(() => !rows.value.some((row) => row.type === 'scope'));
// A filter that matches nothing leaves at most the rows of scopes it hasn't loaded: say so, and offer to clear it.
const noMatch = computed(
  () =>
    store.filter.trim() !== '' &&
    !rows.value.some((row) => row.type === 'object' || row.type === 'loading' || row.type === 'error'),
);
const indexById = computed(() => new Map(rows.value.map((row, index) => [row.id, index])));
const current = computed(() => (store.selected === null ? -1 : (indexById.value.get(store.selected) ?? -1)));

const virtualizer = useVirtualizer<HTMLElement, HTMLElement>(
  computed(() => ({
    count: rows.value.length,
    getScrollElement: () => scroller.value,
    estimateSize: () => rowHeight.value,
    overscan: 12,
    initialRect: { width: 260, height: 600 },
  })),
);
watch(rowHeight, () => virtualizer.value.measure());

const label = (row: TreeRow): string => {
  if (row.type === 'scope') return row.scope.label;
  if (row.type === 'group') return t(`explorer.kind.${row.kind}`);
  if (row.type === 'object') return row.node.ref.name;
  if (row.type === 'more') return moreLabel(row, t, t('explorer.header.separator'));
  return '';
};
const openKey = (row: TreeRow): string => (row.type === 'scope' ? row.scope.key : row.id);
const expandable = (row: TreeRow): boolean =>
  row.type === 'scope' ||
  row.type === 'group' ||
  row.type === 'more' ||
  (row.type === 'object' && row.expandable);
const isOpen = (row: TreeRow): boolean => ('open' in row ? row.open : false);

function setExpanded(row: TreeRow, value: boolean): void {
  // The folded row opens every kind it stands for; it is gone once one is open.
  if (row.type === 'more') {
    if (value) for (const group of row.groups) store.setOpen(group.id, true);
  } else if (row.type === 'scope' && value) store.expandScope(row.scope.key);
  else store.setOpen(openKey(row), value);
}

// Several objects can be selected (XFER-1: export several tables): Mod+click toggles one, Shift+click and
// Shift+arrows select the objects between the anchor and the row. `store.marked` holds them while there are several.
let anchor: string | null = null;
const isSelected = (row: TreeRow | undefined): boolean =>
  row !== undefined && (store.marked.length > 0 ? store.marked.includes(row.id) : row.id === store.selected);

/** The object rows from the anchor to `index`, in tree order. */
function range(index: number): string[] {
  const from = anchor === null ? index : (indexById.value.get(anchor) ?? index);
  const [lo, hi] = from < index ? [from, index] : [index, from];
  return rows.value
    .slice(lo, hi + 1)
    .filter((row) => row.type === 'object')
    .map((row) => row.id);
}

function mark(ids: string[]): void {
  store.marked = ids.length > 1 ? ids : [];
}

function select(index: number, extend = false): void {
  const row = rows.value[index];
  if (!row) return;
  if (extend) mark(range(index));
  else {
    store.marked = [];
    anchor = row.id;
  }
  store.selected = row.id;
  virtualizer.value.scrollToIndex(index, { align: 'auto' });
}

function toggle(index: number): void {
  const row = rows.value[index];
  if (row?.type !== 'object') return;
  const current = store.marked.length > 0 ? store.marked : store.selected !== null ? [store.selected] : [];
  const objects = current.filter((id) => rows.value[indexById.value.get(id) ?? -1]?.type === 'object');
  const next = objects.includes(row.id) ? objects.filter((id) => id !== row.id) : [...objects, row.id];
  const order = (id: string): number => indexById.value.get(id) ?? 0;
  mark(next.sort((a, b) => order(a) - order(b)));
  // Down to one object: that one is the selection, not the row just deselected.
  store.selected = next.length === 1 ? (next[0] ?? row.id) : row.id;
  anchor = store.selected;
}

function activate(row: TreeRow): void {
  if (row.type === 'object') {
    const action = defaultAction(row.node.ref, (id) => shell.commands.exists(id));
    if (action) void shell.commands.execute(action.command, action.args).catch(() => undefined);
  } else if (row.type === 'error') retry(row.scopeKey);
  else if (expandable(row)) setExpanded(row, !isOpen(row));
}

/** A scope that failed to load loads again when its error row is activated. */
function retry(scopeKey: string): void {
  if (!store.loading.has(scopeKey)) void store.loadScope(scopeKey);
}

const typeahead = createTypeahead();

function onKeydown(event: KeyboardEvent): void {
  const list = rows.value;
  const index = current.value;
  const row = list[index];
  switch (event.key) {
    case 'ArrowDown':
      select(Math.min(index + 1, list.length - 1), event.shiftKey);
      break;
    case 'ArrowUp':
      select(Math.max(index - 1, 0), event.shiftKey);
      break;
    case 'Home':
      select(0);
      break;
    case 'End':
      select(list.length - 1);
      break;
    case 'ArrowRight':
      if (!row || !expandable(row)) break;
      if (!isOpen(row)) setExpanded(row, true);
      else if ((list[index + 1]?.depth ?? -1) > row.depth) select(index + 1);
      break;
    case 'ArrowLeft': {
      if (!row) break;
      if (expandable(row) && isOpen(row)) {
        setExpanded(row, false);
        break;
      }
      for (let i = index - 1; i >= 0; i--)
        if ((list[i]?.depth ?? 0) < row.depth) {
          select(i);
          break;
        }
      break;
    }
    case 'Enter':
      if (row) activate(row);
      break;
    case 'ContextMenu':
      openMenuFromKeyboard();
      break;
    case 'F10':
      if (!event.shiftKey) return;
      openMenuFromKeyboard();
      break;
    default: {
      if (event.key.length !== 1 || event.ctrlKey || event.metaKey || event.altKey || event.key === ' ')
        return;
      const found = typeahead(event.key, list.map(label), index);
      if (found !== null) select(found);
      break;
    }
  }
  event.preventDefault();
}

function onClick(event: MouseEvent, index: number): void {
  const row = rows.value[index];
  if (!row) return;
  if (event.shiftKey) {
    mark(range(index));
    store.selected = row.id;
    return;
  }
  if (event.metaKey || event.ctrlKey) {
    toggle(index);
    return;
  }
  store.marked = [];
  anchor = row.id;
  store.selected = row.id;
  if (row.type === 'error') retry(row.scopeKey);
  else if (expandable(row)) setExpanded(row, !isOpen(row));
}

function onDblclick(index: number): void {
  const row = rows.value[index];
  if (row?.type === 'object') activate(row);
}

// explorer.reveal selects a row that may not be rendered yet: scroll it into view.
watch(
  () => store.revealed,
  async () => {
    await nextTick();
    if (current.value >= 0) select(current.value);
  },
);

// The object context menu (WP 2.1 item 5): one menu for the tree, filled for the row it opened on. Every feature's
// `objectContext` contributions show, run with source 'menu'.
const menuRef = shallowRef<ObjectRef | null>(null);
/** Every selected object's ref when the menu opened on a multi-selection, else empty. */
const menuRefs = shallowRef<ObjectRef[]>([]);
const refOfRow = (row: TreeRow | undefined): ObjectRef | null => {
  if (row?.type === 'object') return row.node.ref;
  if (row?.type === 'scope') return store.refOf(row.scope);
  return null;
};
const markedRefs = (): ObjectRef[] =>
  store.marked
    .map((id) => refOfRow(rows.value[indexById.value.get(id) ?? -1]))
    .filter((r): r is ObjectRef => r !== null);
const menuEntries = computed(() => {
  const ref = menuRef.value;
  if (!ref) return [];
  return objectMenu(internal.registry.menus, {
    exists: (id) => internal.commands.exists(id),
    inScope: (id) => internal.commands.inScope(id),
    context: {
      ...internal.context.view,
      target: {
        ref,
        connectionId: ref.connectionId,
        ...(menuRefs.value.length > 1 ? { refs: menuRefs.value } : {}),
      },
    },
    title: (id, override) => {
      const key = override ?? internal.commands.get(id)?.title ?? id;
      return i18n.te(key) ? t(key) : key;
    },
  });
});

function onContextmenu(event: MouseEvent, index: number): void {
  const row = rows.value[index];
  const ref = refOfRow(row);
  if (!row || !ref) {
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (store.marked.includes(row.id)) {
    menuRefs.value = markedRefs();
  } else {
    store.marked = [];
    anchor = row.id;
    menuRefs.value = [];
  }
  store.selected = row.id;
  menuRef.value = ref;
}

/** Shift+F10 and the context-menu key open the menu on the selected row. */
function openMenuFromKeyboard(): void {
  const row = rows.value[current.value];
  const ref = refOfRow(row);
  if (!row || !ref) return;
  menuRef.value = ref;
  menuRefs.value = store.marked.includes(row.id) ? markedRefs() : [];
  const element = document.getElementById(`explorer-node-${row.id}`);
  const box = element?.getBoundingClientRect();
  scroller.value?.dispatchEvent(
    new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: (box?.left ?? 0) + 16,
      clientY: box?.bottom ?? 0,
    }),
  );
}

function runEntry(command: string, args: unknown): void {
  void internal.commands
    .run(command, args, 'menu')
    .catch(
      (error: unknown) => (store.failure = { title: t('explorer.menu.failed'), error: toSuiteError(error) }),
    );
}
</script>

<template>
  <CommonContextMenu>
    <CommonContextMenuTrigger as-child>
      <div
        ref="scroller"
        role="tree"
        tabindex="0"
        class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-inset"
        :aria-label="t('explorer.panel.title')"
        aria-multiselectable="true"
        :aria-activedescendant="
          store.selected !== null && current >= 0 ? `explorer-node-${store.selected}` : undefined
        "
        data-testid="explorer.tree"
        @keydown="onKeydown"
      >
        <EmptyState
          v-if="noMatch"
          :title="t('explorer.tree.noMatch', { filter: store.filter.trim() })"
          :clear="() => store.setFilter('')"
          data-testid="explorer.tree.noMatch"
        />
        <div class="relative w-full" :style="{ height: `${virtualizer.getTotalSize()}px` }">
          <div
            v-for="item in virtualizer.getVirtualItems()"
            :key="rows[item.index]?.id ?? item.index"
            role="none"
            class="absolute top-0 left-0 w-full"
            :style="{ transform: `translateY(${item.start}px)` }"
            @click="onClick($event, item.index)"
            @dblclick="onDblclick(item.index)"
            @contextmenu="onContextmenu($event, item.index)"
          >
            <TreeNode
              v-if="rows[item.index]"
              :row="rows[item.index] as TreeRow"
              :selected="isSelected(rows[item.index])"
              :size="rowHeight"
              :flat="flat"
            />
          </div>
        </div>
      </div>
    </CommonContextMenuTrigger>
    <CommonContextMenuContent class="min-w-48" data-testid="explorer.menu">
      <template v-for="(entry, i) in menuEntries" :key="i">
        <CommonContextMenuSeparator v-if="entry === 'separator'" data-testid="explorer.menu.separator" />
        <!-- A disabled entry takes the pointer, so its reason shows as its tooltip; reka never selects it. -->
        <CommonContextMenuItem
          v-else
          :data-testid="`explorer.menu.item.${entry.command}`"
          :disabled="entry.disabledReason !== null"
          :title="entry.disabledReason === null ? undefined : t(entry.disabledReason)"
          class="data-[disabled]:pointer-events-auto"
          @select="runEntry(entry.command, entry.args)"
        >
          {{ entry.label }}
        </CommonContextMenuItem>
      </template>
      <CommonContextMenuItem
        v-if="menuEntries.length === 0 && menuRefs.length > 1"
        disabled
        data-testid="explorer.menu.none"
      >
        {{ t('explorer.menu.noActions') }}
      </CommonContextMenuItem>
    </CommonContextMenuContent>
  </CommonContextMenu>
</template>
