<script setup lang="ts">
import type { ObjectKind } from '@suite/contracts';
import { CommonSpinner } from '@suite/ui-kit';
import {
  ChevronRight,
  Database,
  Eye,
  FolderTree,
  Layers,
  ListOrdered,
  Shapes,
  Split,
  SquareFunction,
  Table,
  Workflow,
  Zap,
} from '@lucide/vue';
import { computed, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { ICONS as SHARED_ICONS } from '#app/shared/icons';
import { highlightRuns } from '../composables/filter';
import { moreLabel, type TreeRow } from '../composables/tree-model';

// One row of the object tree (WAI-ARIA treeitem). A plain component: the tree passes everything in, so rows hold
// no watchers of their own (spec 03 §12).
const props = defineProps<{ row: TreeRow; selected: boolean; size: number }>();
const { t } = useI18n();

const ICONS: Partial<Record<ObjectKind, Component>> = {
  database: Database,
  schema: FolderTree,
  table: Table,
  partition: Split,
  view: Eye,
  materializedView: Layers,
  foreignTable: SHARED_ICONS.foreignTable,
  function: SquareFunction,
  procedure: Workflow,
  trigger: Zap,
  sequence: ListOrdered,
  type: Shapes,
};
const numbers = new Intl.NumberFormat();

const kind = computed<ObjectKind | null>(() => {
  const row = props.row;
  if (row.type === 'scope') return row.scope.kind === 'schema' ? 'schema' : 'database';
  if (row.type === 'group') return row.kind;
  if (row.type === 'object') return row.node.ref.kind;
  return null;
});
const expandable = computed(
  () =>
    props.row.type === 'scope' ||
    props.row.type === 'group' ||
    props.row.type === 'more' ||
    (props.row.type === 'object' && props.row.expandable),
);
const open = computed(() => ('open' in props.row ? props.row.open : false));
const runs = computed(() =>
  props.row.type === 'object' ? highlightRuns(props.row.node.ref.name, props.row.highlights) : [],
);
</script>

<template>
  <div
    :id="`explorer-node-${row.id}`"
    role="treeitem"
    :aria-level="row.depth + 1"
    :aria-expanded="expandable ? open : undefined"
    :aria-selected="selected"
    :aria-disabled="kind === null && row.type !== 'error' && row.type !== 'more' ? true : undefined"
    class="flex cursor-default items-center gap-1.5 pr-2 text-sm select-none"
    :class="
      selected
        ? 'bg-accent text-text font-semibold'
        : [row.type === 'scope' ? 'text-text-2 font-medium' : 'text-text-2', 'hover:bg-accent']
    "
    :style="{ height: `${size}px`, paddingLeft: `${8 + row.depth * 12}px` }"
    :data-testid="`explorer.node.${row.id}`"
  >
    <ChevronRight
      class="size-3.5 shrink-0 transition-transform motion-reduce:transition-none"
      :class="[expandable ? '' : 'invisible', open ? 'rotate-90' : '']"
    />
    <component
      :is="ICONS[kind]"
      v-if="kind && ICONS[kind]"
      class="size-[13px] shrink-0"
      :class="selected ? 'text-accent-strong' : 'text-text-2'"
    />
    <template v-if="row.type === 'scope'">
      <span class="truncate">{{ row.scope.label }}</span>
      <CommonSpinner v-if="row.loading" class="ml-auto size-3" />
    </template>
    <template v-else-if="row.type === 'group'">
      <span class="truncate">{{ t(`explorer.kind.${row.kind}`) }}</span>
      <span class="text-text-3 ml-auto text-[calc(var(--suite-ui-font-size)*11.5/13)] tabular-nums">{{
        numbers.format(row.count)
      }}</span>
    </template>
    <template v-else-if="row.type === 'object'">
      <span class="truncate" :title="row.node.comment">
        <template v-for="(run, i) in runs" :key="i">
          <mark v-if="run.mark" class="bg-transparent font-semibold text-inherit underline">{{
            run.text
          }}</mark>
          <template v-else>{{ run.text }}</template>
        </template>
      </span>
    </template>
    <span
      v-else-if="row.type === 'more'"
      class="text-text-3 truncate"
      :title="moreLabel(row, t, t('explorer.header.separator'))"
      >{{ moreLabel(row, t, t('explorer.header.separator')) }}</span
    >
    <span v-else-if="row.type === 'loading'" class="text-muted-foreground flex items-center gap-1.5 text-xs">
      <CommonSpinner class="size-3" />{{ t('explorer.tree.loading') }}
    </span>
    <template v-else-if="row.type === 'error'">
      <span class="text-destructive truncate text-xs" :title="row.error.message">
        {{ t('explorer.tree.failed', { message: row.error.message }) }}
      </span>
      <span class="ml-auto shrink-0 text-xs underline">{{ t('explorer.tree.retry') }}</span>
    </template>
    <span v-else class="text-muted-foreground text-xs">{{ t('explorer.tree.empty') }}</span>
  </div>
</template>
