<script setup lang="ts">
import { CommonCheckbox } from '@suite/ui-kit';
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';

import type { CheckState, TreeRow } from '../composables/tree-model';

// One row of the diff tree: its check (tri-state for a group or a table with parts), and what the script does to the
// target in words ("New table: gift_cards", "Changed column: status", "Dropped index: orders_legacy_idx", UI-15, board
// NebDiff) after a dot coloured by risk (new green, changed amber, dropped red), and "Destructive" in words where
// applying it loses data, never by colour alone. The focused row is marked by
// its bar and ring, not a fill: the pills keep their contrast on the plain background in every theme.
const props = defineProps<{ row: TreeRow; check: CheckState; focused: boolean; domId: string }>();
const emit = defineEmits<{ toggle: []; focus: [] }>();
const { t } = useI18n();

const DOTS = { added: 'bg-success', removed: 'bg-danger', changed: 'bg-warning' } as const;
const label = computed(() => {
  const item = props.row.item;
  if (!item) return t(`schemaDiff.kind.${props.row.group}`);
  return t(`schemaDiff.words.${item.change}`, { kind: t(`schemaDiff.kindWord.${item.kind}`), name: item.name });
});
const checkValue = computed(() => (props.check === 'mixed' ? 'indeterminate' : props.check === 'true'));
</script>

<template>
  <div
    :id="domId"
    role="treeitem"
    :aria-level="row.level"
    :aria-checked="check"
    :aria-selected="focused"
    :aria-label="label"
    class="flex h-7 cursor-default items-center gap-1.5 pr-2 text-sm"
    :class="[
      focused
        ? 'shadow-[inset_2px_0_0_var(--selection-bar),inset_0_0_0_1px_var(--accent-ring)]'
        : 'hover:bg-surface-2',
    ]"
    :style="{ paddingLeft: `${(row.level - 1) * 16 + 8}px` }"
    :data-testid="`schemaDiff.tree.row.${row.id}`"
    @click="emit('focus')"
  >
    <CommonCheckbox
      :model-value="checkValue"
      tabindex="-1"
      :aria-label="label"
      :data-testid="`schemaDiff.tree.check.${row.id}`"
      @update:model-value="emit('toggle')"
      @click.stop="emit('focus')"
    />
    <span
      v-if="row.item"
      aria-hidden="true"
      class="size-[7px] shrink-0 rounded-full"
      :class="DOTS[row.item.change]"
      :data-change="row.item.change"
    />
    <span
      class="min-w-0 flex-1 truncate"
      :class="row.level === 1 ? 'text-text-3 text-xs' : ''"
      >{{ label }}</span
    >
    <span
      v-if="row.item?.destructive"
      class="text-danger border-danger rounded-sm border px-1 text-xs font-medium"
      data-testid="schemaDiff.tree.destructive"
    >
      {{ t('schemaDiff.destructive') }}
    </span>
  </div>
</template>
