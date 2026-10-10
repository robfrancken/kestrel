<script setup lang="ts">
import { useVirtualizer } from '@tanstack/vue-virtual';
import { computed, shallowRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { useSettingsStore } from '../../../../../shell/stores/settings';
import { useShell } from '../../../../../shell/use-shell';
import { substringMatcher } from '../composables/filter';
import { buildRows, defaultAction, groupKinds, type TreeRow } from '../composables/tree-model';
import { createTypeahead } from '../composables/typeahead';
import { useExplorerStore } from '../stores/explorer';
import TreeNode from './TreeNode.vue';

// The object tree (WP 2.1 item 2): a virtualized WAI-ARIA tree. Focus stays on the tree element and
// aria-activedescendant names the current row; arrows, Home/End, Enter and type-ahead work as the pattern says.
const store = useExplorerStore();
const shell = useShell();
const settings = useSettingsStore();
const { t } = useI18n();

const scroller = shallowRef<HTMLElement | null>(null);
const rowHeight = computed(() => (settings.get('appearance.density') === 'comfortable' ? 28 : 24));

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
  return '';
};
const openKey = (row: TreeRow): string => (row.type === 'scope' ? row.scope.key : row.id);
const expandable = (row: TreeRow): boolean =>
  row.type === 'scope' || row.type === 'group' || (row.type === 'object' && row.expandable);
const isOpen = (row: TreeRow): boolean => ('open' in row ? row.open : false);

function setExpanded(row: TreeRow, value: boolean): void {
  if (row.type === 'scope' && value) store.expandScope(row.scope.key);
  else store.setOpen(openKey(row), value);
}

function select(index: number): void {
  const row = rows.value[index];
  if (!row) return;
  store.selected = row.id;
  virtualizer.value.scrollToIndex(index, { align: 'auto' });
}

function activate(row: TreeRow): void {
  if (row.type === 'object') {
    const action = defaultAction(row.node.ref, (id) => shell.commands.exists(id));
    if (action) void shell.commands.execute(action.command, action.args).catch(() => undefined);
  } else if (expandable(row)) setExpanded(row, !isOpen(row));
}

const typeahead = createTypeahead();

function onKeydown(event: KeyboardEvent): void {
  const list = rows.value;
  const index = current.value;
  const row = list[index];
  switch (event.key) {
    case 'ArrowDown':
      select(Math.min(index + 1, list.length - 1));
      break;
    case 'ArrowUp':
      select(Math.max(index - 1, 0));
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

function onClick(index: number): void {
  const row = rows.value[index];
  if (!row) return;
  store.selected = row.id;
  if (expandable(row)) setExpanded(row, !isOpen(row));
}

function onDblclick(index: number): void {
  const row = rows.value[index];
  if (row?.type === 'object') activate(row);
}

defineExpose({
  rows,
  select,
  scrollToId: (id: string) => {
    const index = indexById.value.get(id);
    if (index !== undefined) select(index);
  },
});
</script>

<template>
  <div
    ref="scroller"
    role="tree"
    tabindex="0"
    class="focus-visible:ring-ring min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-1 focus-visible:ring-inset"
    :aria-label="t('explorer.panel.title')"
    :aria-activedescendant="
      store.selected !== null && current >= 0 ? `explorer-node-${store.selected}` : undefined
    "
    data-testid="explorer.tree"
    @keydown="onKeydown"
  >
    <div class="relative w-full" :style="{ height: `${virtualizer.getTotalSize()}px` }">
      <div
        v-for="item in virtualizer.getVirtualItems()"
        :key="rows[item.index]?.id ?? item.index"
        role="none"
        class="absolute top-0 left-0 w-full"
        :style="{ transform: `translateY(${item.start}px)` }"
        @click="onClick(item.index)"
        @dblclick="onDblclick(item.index)"
      >
        <TreeNode
          v-if="rows[item.index]"
          :row="rows[item.index] as TreeRow"
          :selected="rows[item.index]?.id === store.selected"
          :size="rowHeight"
        />
      </div>
    </div>
  </div>
</template>
