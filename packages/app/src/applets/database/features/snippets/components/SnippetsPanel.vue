<script setup lang="ts">
import { toSuiteError, type Snippet, type SnippetFileRead } from '@suite/contracts';
import { CommonButton, CommonIconTile, CommonInput, CommonKbd } from '@suite/ui-kit';
import { CornerDownLeft, FileDown, FileText, FileUp, Pencil, Plus, Trash2 } from '@lucide/vue';
import { useVirtualList } from '@vueuse/core';
import { computed, nextTick, onMounted, ref, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import EmptyState from '#app/shared/components/EmptyState.vue';
import { visibleControls } from '#app/shared/controls';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useShell } from '#app/shell/use-shell';
import { exportSnippets, readSnippetFile } from '../composables/files';
import {
  focusAndKeep,
  panelRequest,
  restoreFocus,
  takeRequest,
  type PanelRequest,
} from '../composables/host';
import { filterSnippets, visibleSnippets } from '../composables/library';
import { useSnippets } from '../stores/snippets';
import ImportDialog from './ImportDialog.vue';
import SnippetDialog from './SnippetDialog.vue';

// The snippets panel (WP 5.13 plan §2.10–§2.11; UI-27, board NebSnippets: each row leads with a file tile): a
// search, then this connection's snippets and those for every
// connection, as a virtualized list. Enter or Insert inserts through query.insertSnippet; F2 edits, Delete deletes.
// Library text came from the user or a file: it renders as text, with control and bidi characters as escapes.

type Row = { kind: 'header'; group: 'connection' | 'global' } | { kind: 'snippet'; snippet: Snippet };

const HEADER_HEIGHT = 28;
const ROW_HEIGHT = 52;
/** The body's start on one line (UI-15, board NebSnippets), under a snippet without a description. */
const preview = (body: string): string => visibleControls(body.replace(/\s+/g, ' ').trim());

const shell = useShell();
const store = useSnippets();
const connections = useConnectionsStore();
const { t } = useI18n();

const canInsert = shell.commands.exists('query.insertSnippet');
// UI clarity: why Insert is disabled, or null when it isn't.
const insertBlocked = canInsert ? null : t('snippets.item.insertUnavailable');
const connectionId = computed(() => shell.context.get('connection.id'));
const connectionName = computed(() => connections.byId(connectionId.value)?.name ?? '');
const search = ref('');
const searchInput = useTemplateRef<{ $el?: HTMLElement } | HTMLElement>('searchInput');
const root = useTemplateRef<HTMLElement>('root');

const groups = computed(() => {
  const { connection, global } = visibleSnippets(store.library.value, connectionId.value);
  return {
    connection: filterSnippets(connection, search.value),
    global: filterSnippets(global, search.value),
  };
});
/** What the panel lists, in order: what Export… writes. */
const listed = computed(() => [...groups.value.connection, ...groups.value.global]);
// UI clarity: why Export is disabled, or null when it isn't.
const exportBlocked = computed(() => (listed.value.length === 0 ? t('snippets.panel.exportNone') : null));
const rows = computed<Row[]>(() => {
  const out: Row[] = [];
  const add = (group: 'connection' | 'global', snippets: Snippet[]): void => {
    if (snippets.length === 0) return;
    // Groups only when there is a connection to group by.
    if (connectionId.value !== null) out.push({ kind: 'header', group });
    for (const snippet of snippets) out.push({ kind: 'snippet', snippet });
  };
  add('connection', groups.value.connection);
  add('global', groups.value.global);
  return out;
});
const { list, containerProps, wrapperProps, scrollTo } = useVirtualList(rows, {
  itemHeight: (index) => (rows.value[index]?.kind === 'header' ? HEADER_HEIGHT : ROW_HEIGHT),
  overscan: 10,
});

/** The row Tab lands on (roving tabindex): the last one focused, else the first. */
const current = ref<string | null>(null);
const tabStop = computed(() =>
  listed.value.some((s) => s.id === current.value) ? current.value : (listed.value[0]?.id ?? null),
);

const dialog = shallowRef<{ snippet: Snippet | null } | null>(null);
const importing = shallowRef<SnippetFileRead | null>(null);

function element(target: { $el?: HTMLElement } | HTMLElement | null): HTMLElement | null {
  if (!target) return null;
  return target instanceof HTMLElement ? target : (target.$el ?? null);
}

function focusSearch(): void {
  const el = element(searchInput.value);
  (el?.matches('input') ? el : el?.querySelector('input'))?.focus();
}

async function focusRow(id: string): Promise<void> {
  const index = rows.value.findIndex((row) => row.kind === 'snippet' && row.snippet.id === id);
  if (index === -1) return;
  current.value = id;
  scrollTo(index);
  await nextTick();
  document.querySelector<HTMLElement>(`[data-testid="snippets.item.${CSS.escape(id)}"]`)?.focus();
}

function move(id: string, by: number): void {
  const at = listed.value.findIndex((s) => s.id === id);
  const next = listed.value[at + by];
  if (next) void focusRow(next.id);
  else if (by < 0) focusSearch();
}

async function insert(snippet: Snippet): Promise<void> {
  if (!canInsert) return;
  await shell.commands.execute('query.insertSnippet', { body: snippet.body }).catch(report);
}

function report(cause: unknown): void {
  shell.toasts.show({ kind: 'error', title: t('snippets.error', { message: toSuiteError(cause).message }) });
}

async function remove(snippet: Snippet): Promise<void> {
  const confirmed = await shell.dialogs.confirm({
    title: t('snippets.delete.title'),
    message: t('snippets.delete.message', { name: visibleControls(snippet.name) }),
    confirmLabel: t('snippets.delete.confirm'),
    destructive: true,
  });
  if (!confirmed) return;
  const at = listed.value.findIndex((s) => s.id === snippet.id);
  try {
    await store.remove(snippet.id);
  } catch (cause) {
    report(cause);
    return;
  }
  const next = listed.value[Math.min(at, listed.value.length - 1)];
  if (next) void focusRow(next.id);
  else focusSearch();
}

function onRowKeydown(event: KeyboardEvent, snippet: Snippet): void {
  if (event.target !== event.currentTarget) return;
  switch (event.key) {
    case 'ArrowDown':
      move(snippet.id, 1);
      break;
    case 'ArrowUp':
      move(snippet.id, -1);
      break;
    case 'Home':
      if (listed.value[0]) void focusRow(listed.value[0].id);
      break;
    case 'End':
      if (listed.value.at(-1)) void focusRow(listed.value.at(-1)!.id);
      break;
    case 'Enter':
      void insert(snippet);
      break;
    case 'F2':
      dialog.value = { snippet };
      break;
    case 'Delete':
    case 'Backspace':
      void remove(snippet);
      break;
    case 'Escape':
      if (!restoreFocus()) return;
      break;
    default:
      return;
  }
  event.preventDefault();
}

function onSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'ArrowDown' && listed.value[0]) {
    event.preventDefault();
    void focusRow(listed.value[0].id);
  } else if (event.key === 'Escape' && restoreFocus()) event.preventDefault();
}

async function startImport(): Promise<void> {
  const read = await readSnippetFile(shell);
  if (!read) return;
  if (read.snippets.length === 0) {
    shell.toasts.show({ kind: 'info', title: t('snippets.import.none') });
    return;
  }
  importing.value = read;
}

async function finishImport(scope: string | null): Promise<void> {
  const read = importing.value;
  importing.value = null;
  if (!read) return;
  try {
    const { added, skipped } = await store.addImported(read.snippets, scope);
    shell.toasts.show({
      kind: 'success',
      title: added === 1 ? t('snippets.import.doneOne') : t('snippets.import.doneMany', { count: added }),
      ...(skipped > 0
        ? {
            reason:
              skipped === 1
                ? t('snippets.import.skippedOne')
                : t('snippets.import.skippedMany', { count: skipped }),
          }
        : {}),
    });
  } catch (cause) {
    report(cause);
  }
}

function handle(request: PanelRequest | null): void {
  if (request === 'new') dialog.value = { snippet: null };
  else if (request === 'search') void nextTick(() => focusAndKeep(() => root.value, focusSearch));
}

watch(panelRequest, (request) => {
  if (request) handle(takeRequest());
});
onMounted(() => handle(takeRequest()));
</script>

<template>
  <div ref="root" class="flex h-full min-h-0 flex-col" data-testid="snippets.panel">
    <div class="border-line-faint flex shrink-0 items-center gap-1 border-b p-2">
      <CommonInput
        ref="searchInput"
        v-model="search"
        type="search"
        class="h-7 flex-1 text-xs"
        :placeholder="t('snippets.panel.search.placeholder')"
        :aria-label="t('snippets.panel.search.label')"
        data-testid="snippets.panel.search"
        @keydown="onSearchKeydown"
      />
      <CommonButton
        size="icon"
        variant="ghost"
        class="size-7"
        :aria-label="t('snippets.panel.new')"
        :title="t('snippets.panel.new')"
        data-testid="snippets.panel.new"
        @click="dialog = { snippet: null }"
      >
        <Plus class="size-3.5" />
      </CommonButton>
      <CommonButton
        size="icon"
        variant="ghost"
        class="size-7"
        :aria-label="t('snippets.panel.import')"
        :title="t('snippets.panel.import')"
        data-testid="snippets.panel.import"
        @click="startImport"
      >
        <FileUp class="size-3.5" />
      </CommonButton>
      <CommonButton
        size="icon"
        variant="ghost"
        class="size-7"
        :aria-label="t('snippets.panel.export')"
        :title="exportBlocked ? undefined : t('snippets.panel.export')"
        :disabled-reason="exportBlocked"
        data-testid="snippets.panel.export"
        @click="exportSnippets(shell, listed)"
      >
        <FileDown class="size-3.5" />
      </CommonButton>
    </div>
    <div v-if="rows.length === 0" class="min-h-0 flex-1" data-testid="snippets.empty">
      <EmptyState
        v-if="search.trim()"
        :title="t('snippets.empty.noMatch', { query: visibleControls(search.trim()) })"
        :clear="() => (search = '')"
      />
      <EmptyState
        v-else
        :title="t('snippets.empty.title')"
        :description="t('snippets.empty.description')"
        :action="{ label: t('snippets.panel.new'), commandId: 'snippets.new' }"
      />
    </div>
    <div v-else v-bind="containerProps" class="min-h-0 flex-1 overflow-auto" data-testid="snippets.list">
      <div v-bind="wrapperProps" role="list" :aria-label="t('snippets.panel.list')">
        <template
          v-for="item in list"
          :key="item.data.kind === 'header' ? item.data.group : item.data.snippet.id"
        >
          <div
            v-if="item.data.kind === 'header'"
            role="listitem"
            class="text-text-3 flex items-end px-3 pb-1 text-xs"
            :style="{ height: `${HEADER_HEIGHT}px` }"
            :data-testid="`snippets.group.${item.data.group}`"
          >
            <span role="heading" aria-level="3">{{
              item.data.group === 'connection'
                ? `${t('snippets.panel.thisConnection')} · ${connectionName}`
                : t('snippets.panel.allConnections')
            }}</span>
          </div>
          <div
            v-else
            role="listitem"
            :tabindex="item.data.snippet.id === tabStop ? 0 : -1"
            :aria-label="
              item.data.snippet.prefix
                ? `${visibleControls(item.data.snippet.name)}, ${item.data.snippet.prefix}`
                : visibleControls(item.data.snippet.name)
            "
            class="group hover:bg-surface-2 focus-visible:ring-focus flex items-center gap-3 px-3 outline-none focus-visible:ring-2 focus-visible:ring-inset"
            :style="{ height: `${ROW_HEIGHT}px` }"
            :data-testid="`snippets.item.${item.data.snippet.id}`"
            @focus="current = item.data.snippet.id"
            @keydown="onRowKeydown($event, item.data.snippet)"
            @dblclick="insert(item.data.snippet)"
          >
            <CommonIconTile :size="30" applet="database"><FileText aria-hidden="true" /></CommonIconTile>
            <div
              class="min-w-0 flex-1"
              :title="
                item.data.snippet.description ? visibleControls(item.data.snippet.description) : undefined
              "
            >
              <div class="flex min-w-0 items-center gap-2">
                <span class="truncate text-sm font-medium" translate="no">{{
                  visibleControls(item.data.snippet.name)
                }}</span>
                <CommonKbd v-if="item.data.snippet.prefix" class="shrink-0">{{
                  item.data.snippet.prefix
                }}</CommonKbd>
              </div>
              <div v-if="item.data.snippet.description" class="text-text-2 truncate text-xs" translate="no">
                {{ visibleControls(item.data.snippet.description) }}
              </div>
              <div
                v-else
                class="text-text-3 truncate font-mono text-xs"
                translate="no"
                :data-testid="`snippets.preview.${item.data.snippet.id}`"
              >
                {{ preview(item.data.snippet.body) }}
              </div>
            </div>
            <!-- Off, Insert takes the row's roving tab stop, so keyboards reach its reason. -->
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-7 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 focus-visible:opacity-100"
              :tabindex="insertBlocked !== null && item.data.snippet.id === tabStop ? 0 : -1"
              :disabled-reason="insertBlocked"
              :aria-label="t('snippets.item.insert')"
              :title="insertBlocked ? undefined : t('snippets.item.insert')"
              :data-testid="`snippets.item.${item.data.snippet.id}.insert`"
              @click="insert(item.data.snippet)"
            >
              <CornerDownLeft class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-7 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
              tabindex="-1"
              :aria-label="t('snippets.item.edit')"
              :title="t('snippets.item.edit')"
              :data-testid="`snippets.item.${item.data.snippet.id}.edit`"
              @click="dialog = { snippet: item.data.snippet }"
            >
              <Pencil class="size-3.5" />
            </CommonButton>
            <CommonButton
              size="icon"
              variant="ghost"
              class="size-7 shrink-0 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100"
              tabindex="-1"
              :aria-label="t('snippets.item.delete')"
              :title="t('snippets.item.delete')"
              :data-testid="`snippets.item.${item.data.snippet.id}.delete`"
              @click="remove(item.data.snippet)"
            >
              <Trash2 class="size-3.5" />
            </CommonButton>
          </div>
        </template>
      </div>
    </div>
    <SnippetDialog
      v-if="dialog"
      :snippet="dialog.snippet"
      :connection-id="connectionId"
      :connection-name="connectionName"
      :store="store"
      @close="dialog = null"
    />
    <ImportDialog
      v-if="importing"
      :found="importing.snippets.length"
      :invalid="importing.skipped"
      :connection-id="connectionId"
      :connection-name="connectionName"
      @confirm="finishImport"
      @cancel="importing = null"
    />
  </div>
</template>
