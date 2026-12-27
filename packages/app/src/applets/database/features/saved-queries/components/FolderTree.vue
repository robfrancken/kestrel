<script setup lang="ts">
import { CommonButton, CommonNativeSelect, CommonNativeSelectOption } from '@suite/ui-kit';
import {
  ChevronDown,
  ChevronRight,
  FileCode,
  Folder,
  FolderInput,
  FolderOpen,
  Pencil,
  Trash2,
} from '@lucide/vue';
import { useVirtualList } from '@vueuse/core';
import { computed, nextTick, ref, toRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { ICONS } from '#app/shared/icons';
import { useSidebarRowHeight } from '#app/shared/row-height';
import type { TreeRow } from '../composables/library';

// The saved-query tree as a flat, virtualized list of rows (role tree). Rows are draggable: drop a query or folder on
// a folder to move it inside, on a query to put it just before that query. From the keyboard: Enter opens, F2
// renames, Delete deletes, and "Move to folder" shows a folder select. A row's actions show on hover or focus, over its
// right end, so names keep the row's width; while a row shows its folder select, they sit in line after it.
const props = defineProps<{
  rows: TreeRow[];
  folders: { id: string; label: string }[];
  canOpen: boolean;
  scopeLabel: (connectionId: string | null) => string;
}>();
const emit = defineEmits<{
  toggle: [folderId: string];
  open: [queryId: string];
  renameQuery: [queryId: string];
  renameFolder: [folderId: string];
  deleteQuery: [queryId: string];
  deleteFolder: [folderId: string];
  /** `beforeQueryId`: drop position; null = last in the folder. */
  drop: [
    item: { kind: 'query' | 'folder'; id: string },
    folderId: string | null,
    beforeQueryId: string | null,
  ];
}>();
const { t } = useI18n();

const rowHeight = useSidebarRowHeight();
const ROOT = '__root__';
const STATIC_ACTIONS = 'flex shrink-0 items-center gap-1.5';
const ACTIONS = `${STATIC_ACTIONS} bg-accent absolute inset-y-0 right-1 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100`;
const { list, containerProps, wrapperProps } = useVirtualList(toRef(props, 'rows'), {
  itemHeight: () => rowHeight.value,
  overscan: 20,
});

const dragging = ref<{ kind: 'query' | 'folder'; id: string } | null>(null);
const over = ref<string | null>(null);
const moving = ref<string | null>(null);

const nameOf = (row: TreeRow): string =>
  row.node.kind === 'folder' ? row.node.folder.name : row.node.query.name;

function onDragStart(event: DragEvent, row: TreeRow): void {
  dragging.value = { kind: row.node.kind, id: row.node.id };
  event.dataTransfer?.setData('text/plain', nameOf(row));
  if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
}

function onDragOver(event: DragEvent, row: TreeRow): void {
  if (!dragging.value || dragging.value.id === row.node.id) return;
  event.preventDefault();
  event.stopPropagation();
  over.value = row.node.id;
}

function onDrop(event: DragEvent, row: TreeRow): void {
  event.preventDefault();
  event.stopPropagation();
  const item = dragging.value;
  dragging.value = null;
  over.value = null;
  if (!item || item.id === row.node.id) return;
  if (row.node.kind === 'folder') emit('drop', item, row.node.id, null);
  else emit('drop', item, row.node.query.folderId, item.kind === 'query' ? row.node.id : null);
}

function onRootDragOver(event: DragEvent): void {
  if (dragging.value) event.preventDefault();
}

function onRootDrop(event: DragEvent): void {
  event.preventDefault();
  const item = dragging.value;
  dragging.value = null;
  over.value = null;
  if (item) emit('drop', item, null, null);
}

function onDragEnd(): void {
  dragging.value = null;
  over.value = null;
}

function onKeydown(event: KeyboardEvent, row: TreeRow): void {
  if (event.target !== event.currentTarget) return;
  const { node } = row;
  if (event.key === 'Enter') {
    if (node.kind === 'query' && props.canOpen) emit('open', node.id);
    else if (node.kind === 'folder') emit('toggle', node.id);
  } else if (event.key === 'F2') {
    if (node.kind === 'query') emit('renameQuery', node.id);
    else emit('renameFolder', node.id);
  } else if (event.key === 'Delete' || event.key === 'Backspace') {
    if (node.kind === 'query') emit('deleteQuery', node.id);
    else emit('deleteFolder', node.id);
  } else if (node.kind === 'folder' && event.key === 'ArrowRight' && !row.expanded) {
    emit('toggle', node.id);
  } else if (node.kind === 'folder' && event.key === 'ArrowLeft' && row.expanded) {
    emit('toggle', node.id);
  } else return;
  event.preventDefault();
}

/** "Move to folder": shows a folder select in the row and focuses it. */
async function toggleMove(row: TreeRow): Promise<void> {
  moving.value = moving.value === row.node.id ? null : row.node.id;
  if (moving.value === null) return;
  await nextTick();
  document
    .querySelector<HTMLSelectElement>(`[data-testid="saved-queries.${row.node.kind}.${row.node.id}.moveTo"]`)
    ?.focus();
}

function moveTo(row: TreeRow, value: unknown): void {
  moving.value = null;
  if (typeof value !== 'string' || value === '') return;
  emit('drop', { kind: row.node.kind, id: row.node.id }, value === ROOT ? null : value, null);
}

/** A folder can't move into itself; the library also refuses its subfolders. */
const targetsFor = (row: TreeRow) => props.folders.filter((f) => f.id !== row.node.id);

const moveLabel = computed(() => (row: TreeRow) => t('saved-queries.query.moveTo', { name: nameOf(row) }));
</script>

<template>
  <div
    v-bind="containerProps"
    class="min-h-0 flex-1"
    data-testid="saved-queries.root"
    @dragover="onRootDragOver"
    @drop="onRootDrop"
  >
    <div v-bind="wrapperProps" role="tree" :aria-label="t('saved-queries.panel.tree')">
      <div
        v-for="{ data: row } in list"
        :key="row.node.id"
        role="treeitem"
        tabindex="0"
        :aria-level="row.depth + 1"
        :aria-expanded="row.node.kind === 'folder' ? row.expanded : undefined"
        :draggable="true"
        class="group hover:bg-accent focus-within:bg-accent focus-visible:ring-ring text-text-2 relative flex items-center gap-1.5 pr-1 text-xs outline-none focus-visible:ring-2"
        :class="{ 'bg-accent': over === row.node.id }"
        :style="{ height: `${rowHeight}px`, paddingLeft: `${4 + row.depth * 14}px` }"
        :data-testid="`saved-queries.${row.node.kind}.${row.node.id}`"
        @dragstart="onDragStart($event, row)"
        @dragover="onDragOver($event, row)"
        @drop="onDrop($event, row)"
        @dragend="onDragEnd"
        @keydown="onKeydown($event, row)"
      >
        <template v-if="row.node.kind === 'folder'">
          <CommonButton
            size="icon"
            variant="ghost"
            class="size-5"
            tabindex="-1"
            :aria-label="
              t(row.expanded ? 'saved-queries.folder.collapse' : 'saved-queries.folder.expand', {
                name: row.node.folder.name,
              })
            "
            :title="
              t(row.expanded ? 'saved-queries.folder.collapse' : 'saved-queries.folder.expand', {
                name: row.node.folder.name,
              })
            "
            :data-testid="`saved-queries.folder.${row.node.id}.toggle`"
            @click="emit('toggle', row.node.id)"
          >
            <ChevronDown v-if="row.expanded" class="size-3.5" />
            <ChevronRight v-else class="size-3.5" />
          </CommonButton>
          <FolderOpen v-if="row.expanded" class="text-text-3 size-[13px] shrink-0" />
          <Folder v-else class="text-text-3 size-[13px] shrink-0" />
          <span class="min-w-0 flex-1 truncate font-medium" translate="no">{{ row.node.folder.name }}</span>
          <CommonNativeSelect
            v-if="moving === row.node.id"
            class="h-6 py-0 text-xs"
            model-value=""
            :aria-label="moveLabel(row)"
            :data-testid="`saved-queries.${row.node.kind}.${row.node.id}.moveTo`"
            @update:model-value="moveTo(row, $event)"
            @keydown.escape.stop="moving = null"
          >
            <CommonNativeSelectOption value="" disabled>{{ moveLabel(row) }}</CommonNativeSelectOption>
            <CommonNativeSelectOption :value="ROOT">{{
              t('saved-queries.topLevel')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="option in targetsFor(row)" :key="option.id" :value="option.id">
              {{ option.label }}
            </CommonNativeSelectOption>
          </CommonNativeSelect>
          <span :class="moving === row.node.id ? STATIC_ACTIONS : ACTIONS">
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.folder.move')"
              :title="t('saved-queries.folder.move')"
              :data-testid="`saved-queries.folder.${row.node.id}.move`"
              @click="toggleMove(row)"
            >
              <FolderInput class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.folder.rename')"
              :title="t('saved-queries.folder.rename')"
              :data-testid="`saved-queries.folder.${row.node.id}.rename`"
              @click="emit('renameFolder', row.node.id)"
            >
              <Pencil class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.folder.delete')"
              :title="t('saved-queries.folder.delete')"
              :data-testid="`saved-queries.folder.${row.node.id}.delete`"
              @click="emit('deleteFolder', row.node.id)"
            >
              <Trash2 class="size-3.5" />
            </CommonButton>
          </span>
        </template>
        <template v-else>
          <FileCode class="text-text-3 ml-5 size-[13px] shrink-0" />
          <span class="min-w-0 flex-1 truncate" :title="row.node.query.sql" translate="no">{{
            row.node.query.name
          }}</span>
          <CommonNativeSelect
            v-if="moving === row.node.id"
            class="h-6 py-0 text-xs"
            model-value=""
            :aria-label="moveLabel(row)"
            :data-testid="`saved-queries.${row.node.kind}.${row.node.id}.moveTo`"
            @update:model-value="moveTo(row, $event)"
            @keydown.escape.stop="moving = null"
          >
            <CommonNativeSelectOption value="" disabled>{{ moveLabel(row) }}</CommonNativeSelectOption>
            <CommonNativeSelectOption :value="ROOT">{{
              t('saved-queries.topLevel')
            }}</CommonNativeSelectOption>
            <CommonNativeSelectOption v-for="option in targetsFor(row)" :key="option.id" :value="option.id">
              {{ option.label }}
            </CommonNativeSelectOption>
          </CommonNativeSelect>
          <!-- A connection's name, or the app's word for every connection. -->
          <span
            v-else
            class="text-text-3 max-w-24 shrink-0 truncate"
            :translate="row.node.query.connectionId === null ? undefined : 'no'"
          >
            {{ scopeLabel(row.node.query.connectionId) }}
          </span>
          <span :class="moving === row.node.id ? STATIC_ACTIONS : ACTIONS">
            <CommonButton
              v-if="canOpen"
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.query.open')"
              :title="t('saved-queries.query.open')"
              :data-testid="`saved-queries.query.${row.node.id}.open`"
              @click="emit('open', row.node.id)"
            >
              <component :is="ICONS.openInQueryTab" class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.query.move')"
              :title="t('saved-queries.query.move')"
              :data-testid="`saved-queries.query.${row.node.id}.move`"
              @click="toggleMove(row)"
            >
              <FolderInput class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.query.rename')"
              :title="t('saved-queries.query.rename')"
              :data-testid="`saved-queries.query.${row.node.id}.rename`"
              @click="emit('renameQuery', row.node.id)"
            >
              <Pencil class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-6"
              :aria-label="t('saved-queries.query.delete')"
              :title="t('saved-queries.query.delete')"
              :data-testid="`saved-queries.query.${row.node.id}.delete`"
              @click="emit('deleteQuery', row.node.id)"
            >
              <Trash2 class="size-3.5" />
            </CommonButton>
          </span>
        </template>
      </div>
    </div>
  </div>
</template>
