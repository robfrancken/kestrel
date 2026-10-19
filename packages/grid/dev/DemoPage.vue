<script setup lang="ts">
import type { SortSpec } from '@suite/contracts';
import { CommonButton, CommonCheckbox, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import { computed, ref, shallowRef, watch, watchEffect } from 'vue';

import { DataGrid, type GridMenuItem, type GridTarget } from '../src/index';
import { useDemoEditState } from './edit-state';
import { createSyntheticSource } from './synthetic-source';

// The demo harness (WP 1.9 item 12): `pnpm --filter @suite/grid dev`. The browser tests drive it through its
// data-testids and the query string: ?rows=, ?latency= (ms), ?cacheRows=, ?columns=, ?rowNumbers=1, ?theme=dark,
// ?density=comfortable, ?readOnly=1, ?editorSlot=1 (an `editor-owner_id` slot). Edits the grid emits are staged in
// a local edit state (the playground).
const query = new URLSearchParams(window.location.search);
const numberParam = (name: string): number | undefined => {
  const raw = query.get(name);
  return raw === null || raw === '' || Number.isNaN(Number(raw)) ? undefined : Number(raw);
};

const ROW_CHOICES = [1_000, 100_000, 1_000_000];
const LATENCY_CHOICES = [0, 30, 300];

const rows = ref(numberParam('rows') ?? 1_000_000);
const latency = ref(numberParam('latency') ?? 30);
const cacheRows = numberParam('cacheRows');
const columnCount = numberParam('columns');
const rowNumbers = ref(query.get('rowNumbers') === '1');
const dark = ref(query.get('theme') === 'dark');
const density = ref<'compact' | 'comfortable'>(
  query.get('density') === 'comfortable' ? 'comfortable' : 'compact',
);
const readOnly = ref(query.get('readOnly') === '1');
const editorSlot = query.get('editorSlot') === '1';
/** The demo's `editor-owner_id` slot offers these instead of a text input. */
const OWNERS = [1, 2, 3];
const sort = shallowRef<SortSpec[]>([]);
const lastEvent = ref('');

// A new source when the dataset or its latency changes; the grid follows it.
const source = computed(() =>
  createSyntheticSource({ rows: rows.value, latencyMs: latency.value, cacheRows, columns: columnCount }),
);
const edits = useDemoEditState(computed(() => source.value.rowCount.value));
watch(source, () => {
  sort.value = [];
  edits.discard();
});

// Theme and density live on <html>, as in the app (03 §3); the grid follows data-density.
watchEffect(() => {
  document.documentElement.classList.toggle('dark', dark.value);
  document.documentElement.dataset['density'] = density.value;
});

function log(name: string, payload: unknown): void {
  lastEvent.value = `${name} ${JSON.stringify(payload)}`;
}

// One owner item per target, so the menu shows how the owner's items sit above the grid's copy items.
function contextMenu(target: GridTarget): GridMenuItem[] {
  if (target.kind !== 'cell' && target.kind !== 'gutter') return [];
  return [{ type: 'item', id: 'demo.openRow', label: 'Open row', run: () => log('menu', target) }];
}

function onSort(event: { sort: SortSpec[] }): void {
  // The synthetic source doesn't sort; the demo shows the indicator and the event.
  sort.value = event.sort;
  log('sort-change', event);
}
</script>

<template>
  <div class="demo flex flex-col bg-background text-foreground">
    <header class="flex flex-wrap items-center gap-3 border-b border-border p-2 text-sm">
      <CommonNativeSelect v-model.number="rows" data-testid="demo.rows" class="w-40">
        <CommonNativeSelectOption v-for="count in ROW_CHOICES" :key="count" :value="count">
          {{ count.toLocaleString('en') }} rows
        </CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonNativeSelect v-model.number="latency" data-testid="demo.latency" class="w-40">
        <CommonNativeSelectOption v-for="ms in LATENCY_CHOICES" :key="ms" :value="ms">
          {{ ms }} ms latency
        </CommonNativeSelectOption>
      </CommonNativeSelect>
      <CommonNativeSelect v-model="density" data-testid="demo.density" class="w-36">
        <CommonNativeSelectOption value="compact">Compact</CommonNativeSelectOption>
        <CommonNativeSelectOption value="comfortable">Comfortable</CommonNativeSelectOption>
      </CommonNativeSelect>
      <label class="flex items-center gap-1.5">
        <CommonCheckbox v-model="rowNumbers" data-testid="demo.rowNumbers" />
        Row numbers
      </label>
      <label class="flex items-center gap-1.5">
        <CommonCheckbox v-model="readOnly" data-testid="demo.readOnly" />
        Read-only
      </label>
      <CommonButton
        variant="outline"
        size="sm"
        data-testid="demo.discard"
        :disabled="edits.pending.value === 0"
        @click="edits.discard()"
      >
        Discard {{ edits.pending.value }} changes
      </CommonButton>
      <CommonButton variant="outline" size="sm" data-testid="demo.theme" @click="dark = !dark">
        {{ dark ? 'Light theme' : 'Dark theme' }}
      </CommonButton>
      <code data-testid="demo.lastEvent" class="min-w-0 flex-1 truncate text-xs text-muted-foreground">{{
        lastEvent
      }}</code>
    </header>
    <div class="relative min-h-0 flex-1">
      <DataGrid
        :source="source"
        :sort="sort"
        :row-numbers="rowNumbers"
        alternate-rows
        :context-menu="contextMenu"
        :edit-state="edits.editState.value"
        :read-only="readOnly"
        pinnable
        @sort-change="onSort"
        @header-filter="log('header-filter', $event)"
        @column-resize="log('column-resize', $event)"
        @column-reorder="log('column-reorder', $event)"
        @column-visibility="log('column-visibility', $event)"
        @column-pin="log('column-pin', $event)"
        @selection-change="log('selection-change', $event)"
        @copy="log('copy', $event)"
        @paste="log('paste', $event)"
        @delete-rows="
          log('delete-rows', $event);
          edits.deleteRows($event);
        "
        @edit="
          log('edit', $event);
          edits.edit($event);
        "
        @set-null="
          log('set-null', $event);
          edits.setNull($event);
        "
        @insert-row="
          log('insert-row', $event);
          edits.insertRow();
        "
        @open-cell="log('open-cell', $event)"
        @follow-fk="log('follow-fk', $event)"
      >
        <template v-if="editorSlot" #editor-owner_id="slot">
          <div class="flex h-full items-center gap-1 px-1 text-xs" data-testid="demo.editorSlot">
            <CommonButton
              v-for="owner in OWNERS"
              :key="owner"
              size="xs"
              variant="outline"
              :data-testid="`demo.editorSlot.${owner}`"
              @click="slot.commit(owner, 'none')"
            >
              {{ owner }}
            </CommonButton>
            <CommonButton
              size="xs"
              variant="ghost"
              data-testid="demo.editorSlot.cancel"
              @click="slot.finish('none')"
            >
              ✕
            </CommonButton>
          </div>
        </template>
      </DataGrid>
    </div>
  </div>
</template>

<style scoped>
.demo {
  position: fixed;
  inset: 0;
}
</style>
