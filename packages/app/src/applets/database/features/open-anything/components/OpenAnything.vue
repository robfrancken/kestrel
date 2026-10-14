<script setup lang="ts">
import type { ObjectRef, PromptRequest, SavedQuery } from '@suite/contracts';
import {
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogTitle,
  CommonInput,
} from '@suite/ui-kit';
import { Clock, FileCode, Plug } from '@lucide/vue';
import { computed, shallowRef, useTemplateRef, watch } from 'vue';
import { useI18n } from 'vue-i18n';

import { fuzzyMatch } from '../../../../../services/fuzzy';
import EngineIcon from '../../../../../shared/components/EngineIcon.vue';
import { useActiveOptionInView } from '../../../../../shared/composables/listbox';
import { useConnectionsStore } from '../../../../../shell/stores/connections';
import { useWorkspaceStore } from '../../../../../shell/stores/workspace';
import { useCore, useShell } from '../../../../../shell/use-shell';
import { loadRecent, recordRecent } from '../composables/recent';
import { createLatestSearch, objectAction } from '../composables/sources';
import type { PaletteState } from '../feature';

// The Open Anything palette (WP 2.1 item 8). Objects come from schema.search (debounced, stale responses dropped);
// saved queries (cached), connections and recent objects are matched here. Arrow keys move, Enter runs the item's
// default action, Mod+Enter opens a connection in a new window, `>` switches to the command palette. Enter waits for
// the objects that match the current text, so a fast typist never opens a row left over from earlier text.
const props = defineProps<{ state: PaletteState }>();
// The palette's state lives in the feature (commands set it); these are its refs, not copies.
const { open, query: text, focused, enter } = props.state;
const core = useCore();
const shell = useShell();
const connections = useConnectionsStore();
const workspace = useWorkspaceStore();
const { t } = useI18n();

interface Item {
  key: string;
  group: 'recent' | 'objects' | 'savedQueries' | 'connections';
  label: string;
  detail: string;
  highlights: number[];
  run(modified: boolean): Promise<void>;
}

const highlighted = shallowRef(0);
/** The objects schema.search found for `text` (trimmed). */
const objects = shallowRef<{ text: string; items: { ref: ObjectRef; highlights: number[] }[] }>({
  text: '',
  items: [],
});
const saved = shallowRef<SavedQuery[] | null>(null);
const recent = shallowRef<ObjectRef[]>([]);

const activeConnection = computed(() => {
  const id = workspace.activeConnectionId;
  return id !== null && connections.infos[id] ? id : null;
});

const search = createLatestSearch(
  async (value, signal) => {
    const query = value.trim();
    const connectionId = activeConnection.value;
    if (connectionId === null) return { text: query, items: [] };
    // A failed search still settles the text, so a waiting Enter runs on the other sources.
    const items = await core.schema.search({ connectionId, query, limit: 50 }, { signal }).then(
      (result) => result.items.map((i) => ({ ref: i.ref, highlights: i.highlights })),
      () => [],
    );
    return { text: query, items };
  },
  (result) => {
    objects.value = result ?? { text: '', items: [] };
    highlighted.value = 0;
  },
);
/** Whether the objects shown are the ones for the current text. */
const settled = computed(() => objects.value.text === text.value.trim());

watch(
  () => open.value,
  async (open) => {
    if (!open) return;
    highlighted.value = 0;
    shell.context.set('focus', 'palette');
    // Saved queries are cached; a background refresh keeps them current.
    void core.savedQueries.list().then(
      (list) => (saved.value = list.queries),
      () => undefined,
    );
    const id = activeConnection.value;
    recent.value = id === null ? [] : await loadRecent(core, id).catch(() => []);
  },
  { immediate: true },
);

// Immediate: keys typed before the palette mounted are already in the text.
watch(
  text,
  (value) => {
    highlighted.value = 0;
    if (value.startsWith('>')) {
      open.value = false;
      void shell.commands.execute('app.commandPalette');
      return;
    }
    search.set(value);
  },
  { immediate: true },
);

const plain = (ref: ObjectRef): ObjectRef => JSON.parse(JSON.stringify(ref)) as ObjectRef;
const objectDetail = (ref: ObjectRef): string =>
  [t(`openAnything.kind.${ref.kind}`), ref.schema ?? ref.database].filter(Boolean).join(' · ');

function unavailable(name: string): void {
  shell.toasts.show({
    kind: 'info',
    title: t('openAnything.unavailable'),
    description: t('openAnything.unavailableDetail', { name }),
  });
}

async function openObject(ref: ObjectRef, modified: boolean): Promise<void> {
  const action = objectAction(plain(ref), (id) => shell.commands.exists(id), modified);
  if (!action) return unavailable(ref.name);
  await shell.commands.execute(action.command, action.args);
  await recordRecent(core, ref);
}

async function openSaved(item: SavedQuery): Promise<void> {
  if (shell.commands.exists('query.openSaved'))
    await shell.commands.execute('query.openSaved', { savedQueryId: item.id });
  else if (shell.commands.exists('query.newTab'))
    await shell.commands.execute('query.newTab', {
      sql: item.sql,
      ...(activeConnection.value ? { connectionId: activeConnection.value } : {}),
    });
  else unavailable(item.name);
}

/** Answers the core's prompts while opening a connection ourselves (connections.open isn't registered yet). */
async function answer(request: PromptRequest, connectionId: string): Promise<void> {
  if (request.kind === 'confirm') return; // never asked while opening a connection
  if (request.connectionId !== null && request.connectionId !== connectionId) return;
  if (request.kind === 'hostKey') {
    const ok = await shell.dialogs.confirm({
      title: t('openAnything.hostKey.title'),
      message: t('openAnything.hostKey.message', {
        host: request.host,
        port: request.port,
        keyType: request.keyType,
        fingerprint: request.fingerprintSha256,
      }),
      confirmLabel: t('openAnything.hostKey.confirm'),
    });
    await core.prompts.respond({
      promptId: request.promptId,
      response: { kind: 'hostKey', decision: ok ? 'acceptOnce' : 'reject' },
    });
  } else if (request.kind === 'secret') {
    const value = await shell.dialogs.prompt({
      title: t('openAnything.secret.title'),
      label: request.label,
      secret: true,
    });
    await core.prompts.respond({
      promptId: request.promptId,
      response: { kind: 'secret', value, remember: false },
    });
  } else
    await core.prompts.respond({
      promptId: request.promptId,
      response: { kind: 'keyboardInteractive', answers: null },
    });
}

async function openConnection(id: string, name: string, newWindow: boolean): Promise<void> {
  if (shell.commands.exists('connections.open')) {
    await shell.commands.execute('connections.open', { connectionId: id, newWindow });
    return;
  }
  // Fallback until WP 1.11: open it in this window, the way the shell README describes.
  const stop = core.on('prompt.request', (request) => void answer(request, id).catch(() => undefined));
  try {
    const info = await core.connections.open({ id });
    connections.opened(info);
    workspace.setActiveConnection(id);
  } catch (error) {
    shell.toasts.show({
      kind: 'error',
      title: t('openAnything.openFailed', { name }),
      description:
        error instanceof Error ? error.message : String((error as { message?: unknown }).message ?? error),
    });
  } finally {
    stop();
  }
}

const items = computed<Item[]>(() => {
  const needle = text.value.trim();
  const list: Item[] = [];
  if (needle === '')
    for (const ref of recent.value)
      list.push({
        key: `recent.${ref.schema ?? ref.database ?? ''}.${ref.name}`,
        group: 'recent',
        label: ref.name,
        detail: objectDetail(ref),
        highlights: [],
        run: (modified) => openObject(ref, modified),
      });
  else
    for (const { ref, highlights } of objects.value.items)
      list.push({
        key: `object.${ref.schema ?? ref.database ?? ''}.${ref.name}${ref.signature ? `(${ref.signature})` : ''}`,
        group: 'objects',
        label: ref.name,
        detail: objectDetail(ref),
        highlights,
        run: (modified) => openObject(ref, modified),
      });
  const active = activeConnection.value;
  const queries = (saved.value ?? []).filter((q) => q.connectionId === null || q.connectionId === active);
  const scored = <T,>(entries: T[], name: (entry: T) => string) =>
    entries
      .flatMap((entry) => {
        const match = fuzzyMatch(name(entry), needle);
        return match ? [{ entry, match }] : [];
      })
      .sort((a, b) => (needle === '' ? 0 : b.match.score - a.match.score));
  for (const { entry, match } of scored(queries, (q) => q.name))
    list.push({
      key: `savedQuery.${entry.id}`,
      group: 'savedQueries',
      label: entry.name,
      detail: entry.sql,
      highlights: match.indexes,
      run: () => openSaved(entry),
    });
  for (const { entry, match } of scored([...connections.connections], (c) => c.name))
    list.push({
      key: `connection.${entry.id}`,
      group: 'connections',
      label: entry.name,
      detail: t(`shell.environment.${entry.environment}`),
      highlights: match.indexes,
      run: (modified) => openConnection(entry.id, entry.name, modified),
    });
  return list;
});

const groups = computed(() => {
  const order: Item['group'][] = ['recent', 'objects', 'savedQueries', 'connections'];
  let index = 0;
  return order
    .map((group) => ({
      group,
      items: items.value.filter((i) => i.group === group).map((item) => ({ item, index: index++ })),
    }))
    .filter((g) => g.items.length > 0);
});
const flat = computed(() => groups.value.flatMap((g) => g.items.map((i) => i.item)));
const activeId = computed(() =>
  flat.value[highlighted.value] ? `open-anything-${highlighted.value}` : undefined,
);
const { pointerMoved } = useActiveOptionInView(useTemplateRef<HTMLElement>('list'), activeId);

function runAt(index: number, modified: boolean): void {
  const item = flat.value[index];
  if (!item) return;
  open.value = false;
  void item.run(modified).catch((error: unknown) =>
    shell.toasts.show({
      kind: 'error',
      title: t('openAnything.openFailed', { name: item.label }),
      description: error instanceof Error ? error.message : String(error),
    }),
  );
}

function onKeydown(event: KeyboardEvent): void {
  const count = flat.value.length;
  if (event.key === 'ArrowDown' && count > 0) highlighted.value = (highlighted.value + 1) % count;
  else if (event.key === 'ArrowUp' && count > 0) highlighted.value = (highlighted.value - 1 + count) % count;
  else if (event.key === 'Enter') enter.value = { modified: event.ctrlKey || event.metaKey };
  else return;
  event.preventDefault();
}

function hover(event: MouseEvent, index: number): void {
  if (pointerMoved(event)) highlighted.value = index;
}

watch([enter, settled], ([pending, ready]) => {
  if (!pending || !ready) return;
  enter.value = null;
  runAt(highlighted.value, pending.modified);
});

function runs(label: string, highlights: readonly number[]): { text: string; mark: boolean }[] {
  const marked = new Set(highlights);
  const out: { text: string; mark: boolean }[] = [];
  for (let i = 0; i < label.length; i++) {
    const mark = marked.has(i);
    const last = out.at(-1);
    if (last && last.mark === mark) last.text += label[i] ?? '';
    else out.push({ text: label[i] ?? '', mark });
  }
  return out;
}

const engineOf = (key: string): string | null =>
  key.startsWith('connection.') ? (connections.byId(key.slice('connection.'.length))?.engine ?? null) : null;

watch(
  () => open.value,
  (open) => {
    if (open) return;
    enter.value = null;
    if (shell.context.get('focus') === 'palette') shell.context.set('focus', 'other');
  },
);
</script>

<template>
  <CommonDialog :open="open" @update:open="(value: boolean) => (open = value)">
    <CommonDialogContent
      class="top-24 translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
      :show-close-button="false"
      data-testid="openAnything.dialog"
    >
      <CommonDialogTitle class="sr-only">{{ t('openAnything.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ t('openAnything.placeholder') }}</CommonDialogDescription>
      <CommonInput
        :model-value="text"
        class="rounded-none border-0 border-b shadow-none focus-visible:ring-0"
        :placeholder="t('openAnything.placeholder')"
        role="combobox"
        aria-expanded="true"
        aria-controls="open-anything-list"
        :aria-activedescendant="activeId"
        data-testid="openAnything.input"
        @update:model-value="(value) => (text = String(value))"
        @keydown="onKeydown"
        @focus="focused = true"
        @blur="focused = false"
      />
      <div
        id="open-anything-list"
        ref="list"
        role="listbox"
        class="max-h-96 overflow-y-auto p-1"
        data-testid="openAnything.list"
      >
        <p
          v-if="flat.length === 0"
          class="text-muted-foreground p-4 text-center text-sm"
          data-testid="openAnything.empty"
        >
          {{ t('openAnything.empty') }}
        </p>
        <div v-for="g in groups" :key="g.group" role="group" :aria-label="t(`openAnything.group.${g.group}`)">
          <div class="text-muted-foreground px-2 pt-2 pb-1 text-xs">
            {{ t(`openAnything.group.${g.group}`) }}
          </div>
          <div
            v-for="{ item, index } in g.items"
            :id="`open-anything-${index}`"
            :key="item.key"
            role="option"
            :aria-selected="index === highlighted"
            class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
            :class="index === highlighted ? 'bg-accent text-accent-foreground' : ''"
            :data-testid="`openAnything.item.${item.key}`"
            @mousemove="hover($event, index)"
            @click="runAt(index, false)"
          >
            <EngineIcon v-if="engineOf(item.key)" :engine="engineOf(item.key) ?? ''" />
            <Clock v-else-if="item.group === 'recent'" class="text-muted-foreground size-4 shrink-0" />
            <FileCode
              v-else-if="item.group === 'savedQueries'"
              class="text-muted-foreground size-4 shrink-0"
            />
            <Plug v-else-if="item.group === 'connections'" class="text-muted-foreground size-4 shrink-0" />
            <span class="truncate">
              <template v-for="(run, i) in runs(item.label, item.highlights)" :key="i">
                <mark v-if="run.mark" class="bg-transparent font-semibold text-inherit underline">{{
                  run.text
                }}</mark>
                <template v-else>{{ run.text }}</template>
              </template>
            </span>
            <span class="text-muted-foreground ml-auto max-w-[45%] truncate text-xs">{{ item.detail }}</span>
          </div>
        </div>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
