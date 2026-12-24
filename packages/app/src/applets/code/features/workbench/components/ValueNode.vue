<script setup lang="ts">
import type { CodeValueNode } from '@suite/contracts';
import { ChevronRight, Table2 } from '@lucide/vue';
import { CommonButton } from '@suite/ui-kit';
import { computed, shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { tableColumns, tableFromNode } from '../composables/rows';
import {
  childrenOf,
  hiddenCount,
  keyColumnCh,
  summarize,
  TREE_PAGE as PAGE,
  type ValueChild,
} from '../composables/values';
import RowsTable from './RowsTable.vue';

// One node of the value tree (run-code design §6 "Output"): its key, a one-line summary, and children that render only
// once opened, a page at a time, so a 500-item collection costs one level of rows. A list of rows also opens as a
// table (View as table). A stored run's redacted value is a muted pill whose tooltip says why.
const props = defineProps<{
  node: CodeValueNode;
  /** The key or property name; null for the root. */
  label: string | null;
  note?: ValueChild['note'];
  /** The key column's width in `ch`, the same for every child of one parent. */
  keyCh?: number;
  /** Dot-joined keys from the root, for test ids. */
  path: string;
  depth: number;
}>();
const { t } = useI18n();

const open = shallowRef(props.depth === 0);
const asTable = shallowRef(false);
const limit = shallowRef(PAGE);
const children = computed(() => childrenOf(props.node));
const hasChildren = computed(() => (children.value?.length ?? 0) > 0 || hiddenCount(props.node) > 0);
const shown = computed(() => children.value?.slice(0, limit.value) ?? []);
const more = computed(() => Math.max(0, (children.value?.length ?? 0) - limit.value));
// From every child, not the page shown, so the column keeps its width as Show more adds rows.
const childKeyCh = computed(() => keyColumnCh(children.value ?? []));
const hidden = computed(() => hiddenCount(props.node));
const summary = computed(() => summarize(props.node, t));
/** Whether View as table is offered; the rows are built only once it is chosen. */
const tabular = computed(() => tableColumns(props.node) !== null);
const table = computed(() =>
  asTable.value ? tableFromNode(props.node, (node) => summarize(node, t)) : null,
);
const name = computed(() => props.label ?? summary.value);

/** Colour by kind, from the editor's syntax tokens. */
const TONE: Partial<Record<CodeValueNode['type'], string>> = {
  string: 'text-[var(--editor-string)]',
  int: 'text-[var(--editor-number)]',
  float: 'text-[var(--editor-number)]',
  bool: 'text-[var(--editor-keyword)]',
  null: 'text-[var(--editor-keyword)]',
  date: 'text-[var(--editor-string)]',
  truncated: 'text-text-3 italic',
  // UI design pass v2, board "ComRun": an object's class in bold ink (no colour per applet, principle 8).
  object: 'text-text font-semibold',
};

function toggleTable(): void {
  asTable.value = !asTable.value;
  if (asTable.value) open.value = true;
}
</script>

<template>
  <li>
    <div
      class="hover:bg-surface-3 flex h-6 min-w-0 items-center gap-1 rounded-sm pr-1"
      :style="{ paddingLeft: `${depth * 14}px` }"
      :data-testid="`code.value.${path}`"
    >
      <!-- A plain button: a big list has hundreds of these, and each must stay cheap (Review Focus 5). -->
      <button
        v-if="hasChildren"
        type="button"
        class="text-text-3 hover:text-text focus-visible:ring-ring inline-flex size-5 shrink-0 items-center justify-center rounded-sm outline-none focus-visible:ring-2"
        :aria-expanded="open"
        :aria-label="t(open ? 'code.value.collapse' : 'code.value.expand', { name })"
        :data-testid="`code.value.${path}.toggle`"
        @click="open = !open"
      >
        <ChevronRight
          class="size-3.5 transition-transform duration-[var(--suite-motion-fast)]"
          :class="{ 'rotate-90': open }"
          aria-hidden="true"
        />
      </button>
      <span v-else class="w-5 shrink-0" aria-hidden="true" />
      <span
        v-if="label !== null"
        class="text-text-3 shrink-0 truncate"
        :style="{ width: `${keyCh ?? label.length + 1}ch` }"
        :title="label"
        :data-testid="`code.value.${path}.key`"
        >{{ label }}</span
      >
      <span
        v-if="node.type === 'redacted'"
        class="bg-surface-2 text-text-3 shrink-0 rounded-full px-1.5 text-xs"
        :title="t(`code.value.redactedReason.${node.reason}`)"
        :data-testid="`code.value.${path}.redacted`"
        >{{ summary }}</span
      >
      <span
        v-else
        class="min-w-0 truncate"
        :class="TONE[node.type] ?? 'text-text'"
        :title="summary"
        :data-testid="`code.value.${path}.summary`"
        >{{ summary }}</span
      >
      <span
        v-if="note"
        class="text-text-3 shrink-0 text-xs"
        :title="note === 'hidden' ? t('code.value.hiddenTitle') : undefined"
        :data-testid="`code.value.${path}.note`"
        >{{ t(`code.value.note.${note}`) }}</span
      >
      <CommonButton
        v-if="tabular"
        variant="ghost"
        size="icon-xs"
        class="text-text-3 ml-1 size-5 shrink-0"
        :aria-pressed="asTable"
        :aria-label="t('code.value.viewTable')"
        :title="t('code.value.viewTable')"
        :data-testid="`code.value.${path}.table`"
        @click="toggleTable"
      >
        <Table2 class="size-3.5" aria-hidden="true" />
      </CommonButton>
    </div>
    <template v-if="open && hasChildren">
      <div v-if="asTable && table" class="py-1" :style="{ paddingLeft: `${depth * 14 + 20}px` }">
        <RowsTable :table="table" :name="name" />
      </div>
      <ul v-else>
        <ValueNode
          v-for="child in shown"
          :key="child.key"
          :node="child.node"
          :label="child.key"
          :note="child.note"
          :key-ch="childKeyCh"
          :path="`${path}.${child.key}`"
          :depth="depth + 1"
        />
        <li v-if="more > 0" :style="{ paddingLeft: `${(depth + 1) * 14 + 20}px` }">
          <CommonButton
            variant="ghost"
            size="xs"
            class="text-text-2"
            :data-testid="`code.value.${path}.more`"
            @click="limit += PAGE"
            >{{ t('code.value.more', { count: Math.min(more, PAGE), left: more }) }}</CommonButton
          >
        </li>
        <li
          v-if="hidden > 0"
          class="text-text-3 text-xs italic"
          :style="{ paddingLeft: `${(depth + 1) * 14 + 20}px` }"
          :data-testid="`code.value.${path}.truncated`"
        >
          {{ t('code.value.cut', { count: hidden }) }}
        </li>
      </ul>
    </template>
  </li>
</template>
