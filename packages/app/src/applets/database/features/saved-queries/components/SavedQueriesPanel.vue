<script setup lang="ts">
import { CommonAlert, CommonAlertDescription, CommonButton, CommonInput } from '@suite/ui-kit';
import { FolderPlus } from '@lucide/vue';
import { refDebounced } from '@vueuse/core';
import { computed, onMounted, ref } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { useLibrary } from '../composables/host';
import { buildTree, flattenTree, folderOptions } from '../composables/library';
import FolderTree from './FolderTree.vue';

// The saved-queries panel (WP 2.3 item 8): search, a folder tree with drag and drop, rename, delete and open.
const shell = useShell();
const library = useLibrary();
const connections = useConnectionsStore();
const { t } = useI18n();

const canOpen = shell.commands.exists('query.openSaved');
const search = ref('');
const text = refDebounced(search, 100);
const collapsed = ref(new Set<string>());

const tree = computed(() => buildTree(library.folders.value, library.queries.value, text.value));
const rows = computed(() => flattenTree(tree.value, collapsed.value, text.value.trim() !== ''));
const folders = computed(() => folderOptions(library.folders.value));

const scopeLabel = (connectionId: string | null): string =>
  connectionId === null ? t('saved-queries.global') : (connections.byId(connectionId)?.name ?? '');

function toggle(folderId: string): void {
  const next = new Set(collapsed.value);
  if (!next.delete(folderId)) next.add(folderId);
  collapsed.value = next;
}

function report(cause: unknown): void {
  shell.toasts.show({
    kind: 'error',
    title: t('saved-queries.error', { message: cause instanceof Error ? cause.message : String(cause) }),
  });
}

async function open(queryId: string): Promise<void> {
  await shell.commands.execute('query.openSaved', { savedQueryId: queryId });
}

async function drop(
  item: { kind: 'query' | 'folder'; id: string },
  folderId: string | null,
  beforeQueryId: string | null,
): Promise<void> {
  if (item.kind === 'folder') {
    if (!(await library.moveFolder(item.id, folderId)) && library.error.value) report(library.error.value);
    return;
  }
  const siblings = library.queries.value
    .filter((q) => q.folderId === folderId && q.id !== item.id)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
  const at = beforeQueryId === null ? -1 : siblings.findIndex((q) => q.id === beforeQueryId);
  const index = at === -1 ? siblings.length : at;
  if (!(await library.moveQuery(item.id, folderId, index))) report(library.error.value);
}

async function rename(kind: 'query' | 'folder', id: string): Promise<void> {
  const current =
    kind === 'query'
      ? library.queries.value.find((q) => q.id === id)?.name
      : library.folders.value.find((f) => f.id === id)?.name;
  if (current === undefined) return;
  const name = await shell.dialogs.prompt({
    title: t(kind === 'query' ? 'saved-queries.rename.queryTitle' : 'saved-queries.rename.folderTitle'),
    label: t('saved-queries.rename.label'),
    initial: current,
    confirmLabel: t('saved-queries.rename.confirm'),
  });
  if (!name?.trim() || name.trim() === current) return;
  try {
    if (kind === 'query') await library.renameQuery(id, name.trim());
    else await library.renameFolder(id, name.trim());
  } catch (cause) {
    report(cause);
  }
}

async function remove(kind: 'query' | 'folder', id: string): Promise<void> {
  const name =
    kind === 'query'
      ? library.queries.value.find((q) => q.id === id)?.name
      : library.folders.value.find((f) => f.id === id)?.name;
  if (name === undefined) return;
  const confirmed = await shell.dialogs.confirm({
    title: t(kind === 'query' ? 'saved-queries.delete.queryTitle' : 'saved-queries.delete.folderTitle'),
    message: t(
      kind === 'query' ? 'saved-queries.delete.queryMessage' : 'saved-queries.delete.folderMessage',
      {
        name,
      },
    ),
    confirmLabel: t('saved-queries.delete.confirm'),
    destructive: true,
  });
  if (!confirmed) return;
  try {
    if (kind === 'query') await library.deleteQuery(id);
    else await library.deleteFolder(id);
  } catch (cause) {
    report(cause);
  }
}

async function newFolder(): Promise<void> {
  const name = await shell.dialogs.prompt({
    title: t('saved-queries.newFolderPrompt.title'),
    label: t('saved-queries.newFolderPrompt.label'),
    confirmLabel: t('saved-queries.newFolderPrompt.confirm'),
  });
  if (!name?.trim()) return;
  try {
    await library.createFolder(name.trim(), null);
  } catch (cause) {
    report(cause);
  }
}

onMounted(() => void library.load());
</script>

<template>
  <div class="flex h-full min-h-0 flex-col" data-testid="saved-queries.panel">
    <div class="border-line-faint flex shrink-0 items-center gap-1 border-b p-2">
      <CommonInput
        v-model="search"
        type="search"
        class="h-7 flex-1 text-xs"
        :placeholder="t('saved-queries.search.placeholder')"
        :aria-label="t('saved-queries.search.label')"
        data-testid="saved-queries.search"
      />
      <CommonButton
        size="icon"
        variant="ghost"
        class="size-7"
        :aria-label="t('saved-queries.newFolder')"
        :title="t('saved-queries.newFolder')"
        data-testid="saved-queries.newFolder"
        @click="newFolder"
      >
        <FolderPlus class="size-3.5" />
      </CommonButton>
    </div>
    <!-- A failed load isn't an empty library (WP 3.6, CONS-1). -->
    <CommonAlert
      v-if="library.error.value"
      variant="destructive"
      class="m-2"
      data-testid="saved-queries.error"
    >
      <CommonAlertDescription class="grid gap-2">
        <span>{{ t('saved-queries.loadFailed', { message: library.error.value }) }}</span>
        <CommonButton
          size="sm"
          variant="outline"
          class="justify-self-start"
          data-testid="saved-queries.error.retry"
          @click="library.load()"
          >{{ t('saved-queries.retry') }}</CommonButton
        >
      </CommonAlertDescription>
    </CommonAlert>
    <div
      v-else-if="library.loaded.value && rows.length === 0"
      class="min-h-0 flex-1"
      data-testid="saved-queries.empty"
    >
      <EmptyState
        v-if="text.trim()"
        :title="t('saved-queries.empty.noMatch', { query: text.trim() })"
        :clear="() => (search = '')"
      />
      <EmptyState
        v-else
        :title="t('saved-queries.empty.title')"
        :description="t('saved-queries.empty.description')"
      />
    </div>
    <FolderTree
      v-else
      :rows="rows"
      :folders="folders"
      :can-open="canOpen"
      :scope-label="scopeLabel"
      @toggle="toggle"
      @open="open"
      @rename-query="rename('query', $event)"
      @rename-folder="rename('folder', $event)"
      @delete-query="remove('query', $event)"
      @delete-folder="remove('folder', $event)"
      @drop="drop"
    />
  </div>
</template>
