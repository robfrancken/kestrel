<script setup lang="ts">
import type { EngineId, ObjectKind, ObjectRef, PromptRequest, SavedQuery } from '@suite/contracts';
import {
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
import {
  computed,
  h,
  onScopeDispose,
  shallowRef,
  watch,
  type Component,
  type FunctionalComponent,
} from 'vue';
import { useI18n } from 'vue-i18n';

import { fuzzyMatch } from '#app/services/fuzzy';
import EngineIcon from '#app/shared/components/EngineIcon.vue';
import HighlightedText from '#app/shared/components/palette/HighlightedText.vue';
import PaletteFrame from '#app/shared/components/palette/PaletteFrame.vue';
import PaletteGroup from '#app/shared/components/palette/PaletteGroup.vue';
import PaletteItem from '#app/shared/components/palette/PaletteItem.vue';
import type { PaletteHint, PaletteScope } from '#app/shared/components/palette/types';
import { createLatestSearch } from '#app/shared/composables/latest-search';
import { ICONS } from '#app/shared/icons';
import { useEnvironmentCue } from '#app/shell/cue';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import { useCore, useShell } from '#app/shell/use-shell';
import { loadRecent, recordRecent } from '../composables/recent';
import { objectAction } from '../composables/sources';
import type { PaletteState } from '../feature';

// The Open Anything palette (WP 2.1 item 8). Objects come from schema.search (debounced, stale responses dropped);
// saved queries (cached), connections and recent objects are matched here. Arrow keys move, Enter runs the item's
// default action, Mod+Enter opens a table in a new tab or a connection in a new window, `>` switches to the command
// palette. Enter waits for the objects that match the current text, so a fast typist never opens a row left over from
// earlier text. It draws on the shared palette frame (design-language design §3 item 6), with the window's environment
// cue as its scope pill and footer keycaps for what the highlighted item does. v2 (board ShellOpen): each row's tile in
// the applet's accent, and where the item lives and what it is on the right.
const props = defineProps<{ state: PaletteState }>();
// The palette's state lives in the feature (commands set it); these are its refs, not copies.
const { open, query: text, focused, enter } = props.state;
const core = useCore();
const shell = useShell();
const connections = useConnectionsStore();
const workspace = useWorkspaceStore();
const cue = useEnvironmentCue();
const { t } = useI18n();

const LIST_ID = 'open-anything-list';
const optionId = (index: number): string => `open-anything-${index}`;

interface Item {
  key: string;
  group: 'recent' | 'objects' | 'savedQueries' | 'connections';
  label: string;
  subtitle: string | null;
  icon: Component | undefined;
  highlights: readonly number[];
  /** What Mod+Enter does that Enter doesn't; null when both open the item the same way. */
  modified: 'newTab' | 'newWindow' | null;
  run(modified: boolean): Promise<void>;
}

/** The explorer's icon for each kind of object, so an object looks the same in both. */
const KIND_ICONS: Partial<Record<ObjectKind, Component>> = {
  database: Database,
  schema: FolderTree,
  table: Table,
  partition: Split,
  view: Eye,
  materializedView: Layers,
  foreignTable: ICONS.foreignTable,
  function: SquareFunction,
  procedure: Workflow,
  trigger: Zap,
  sequence: ListOrdered,
  type: Shapes,
};

/** A connection's subtitle: where it is (its host or file) and its environment, so production stands out here too. */
function connectionSubtitle(place: string | null, environment: string): string {
  const name = t(`shell.environment.${environment}`);
  return place ? t('openAnything.connectionSubtitle', { place, environment: name }) : name;
}

/** A connection's engine mark for its icon tile: one component per engine, so a tile never remounts. */
const engineMarks = new Map<EngineId, Component>();
function engineMark(engine: EngineId): Component {
  const known = engineMarks.get(engine);
  if (known) return known;
  const mark: FunctionalComponent = () => h(EngineIcon, { engine, size: 15 });
  engineMarks.set(engine, mark);
  return mark;
}

// The frame owns the input; the typeahead holds keys until it has focus (composables/typeahead.ts).
const isInput = (target: EventTarget | null): boolean =>
  target instanceof Element && target.getAttribute('aria-controls') === LIST_ID;
const onFocusIn = (event: FocusEvent): void => {
  focused.value = isInput(event.target);
};
const onFocusOut = (event: FocusEvent): void => {
  if (isInput(event.target)) focused.value = false;
};
document.addEventListener('focusin', onFocusIn);
document.addEventListener('focusout', onFocusOut);
onScopeDispose(() => {
  document.removeEventListener('focusin', onFocusIn);
  document.removeEventListener('focusout', onFocusOut);
});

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
const objectSubtitle = (ref: ObjectRef): string => {
  const place = ref.schema ?? ref.database;
  const kind = t(`openAnything.kind.${ref.kind}`);
  return place ? t('openAnything.objectSubtitle', { place, kind }) : kind;
};
/** Whether Mod+Enter opens the object's data in a new tab; other objects open the same way with either key. */
const opensNewTab = (ref: ObjectRef): boolean =>
  objectAction(ref, (id) => shell.commands.exists(id), true)?.args['newTab'] === true;
const objectItem = (
  ref: ObjectRef,
  key: string,
  group: 'recent' | 'objects',
  highlights: readonly number[],
): Item => ({
  key,
  group,
  label: ref.name,
  subtitle: objectSubtitle(ref),
  icon: KIND_ICONS[ref.kind],
  highlights,
  modified: opensNewTab(ref) ? 'newTab' : null,
  run: (modified) => openObject(ref, modified),
});

function unavailable(name: string): void {
  shell.toasts.show({
    kind: 'info',
    title: t('openAnything.unavailable'),
    reason: t('openAnything.unavailableDetail', { name }),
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
      confirmLabel: t('openAnything.secret.confirm'),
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
      reason:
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
      list.push(objectItem(ref, `recent.${ref.schema ?? ref.database ?? ''}.${ref.name}`, 'recent', []));
  else
    for (const { ref, highlights } of objects.value.items)
      list.push(
        objectItem(
          ref,
          `object.${ref.schema ?? ref.database ?? ''}.${ref.name}${ref.signature ? `(${ref.signature})` : ''}`,
          'objects',
          highlights,
        ),
      );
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
      subtitle: t('openAnything.savedQuery'),
      icon: ICONS.query,
      highlights: match.indexes,
      modified: null,
      run: () => openSaved(entry),
    });
  for (const { entry, match } of scored([...connections.connections], (c) => c.name))
    list.push({
      key: `connection.${entry.id}`,
      group: 'connections',
      label: entry.name,
      subtitle: connectionSubtitle(entry.host || entry.file, entry.environment),
      icon: engineMark(entry.engine),
      highlights: match.indexes,
      modified: 'newWindow',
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
const activeId = computed(() => (flat.value[highlighted.value] ? optionId(highlighted.value) : undefined));

/** The window's effective environment (its connection's, else its Project environment's). */
const scope = computed((): PaletteScope | null =>
  cue.value ? { tag: cue.value.tag, label: cue.value.label } : null,
);
/** Enter as the frame draws it, with the platform's modifier for Mod+Enter (⌘↵, Ctrl+↵). */
const modEnter = shell.platform.platform === 'darwin' ? '⌘↵' : 'Ctrl+↵';
const hints = computed((): PaletteHint[] => {
  const item = flat.value[highlighted.value];
  const hint = (keys: string, name: string): PaletteHint => ({
    keys,
    label: t(`openAnything.hint.${name}`),
    testid: `openAnything.hint.${name}`,
  });
  return [
    ...(item ? [hint('↵', 'open')] : []),
    ...(item?.modified ? [hint(modEnter, item.modified)] : []),
    hint('>', 'commands'),
  ];
});

function runAt(index: number, modified: boolean): void {
  const item = flat.value[index];
  if (!item) return;
  open.value = false;
  void item.run(modified).catch((error: unknown) =>
    shell.toasts.show({
      kind: 'error',
      title: t('openAnything.openFailed', { name: item.label }),
      reason: error instanceof Error ? error.message : String(error),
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

watch([enter, settled], ([pending, ready]) => {
  if (!pending || !ready) return;
  enter.value = null;
  runAt(highlighted.value, pending.modified);
});

watch(
  () => open.value,
  (open) => {
    if (open) return;
    enter.value = null;
    focused.value = false;
    if (shell.context.get('focus') === 'palette') shell.context.set('focus', 'other');
  },
);
</script>

<template>
  <PaletteFrame
    v-model:open="open"
    v-model:query="text"
    :title="t('openAnything.title')"
    :placeholder="t('openAnything.placeholder')"
    :scope="scope"
    :hints="hints"
    :list-id="LIST_ID"
    :active-descendant="activeId"
    testid="openAnything"
    @keydown="onKeydown"
  >
    <PaletteGroup v-for="g in groups" :key="g.group" :label="t(`openAnything.group.${g.group}`)">
      <PaletteItem
        v-for="{ item, index } in g.items"
        :id="optionId(index)"
        :key="item.key"
        :selected="index === highlighted"
        :icon="item.icon"
        applet="database"
        :data-testid="`openAnything.item.${item.key}`"
        @highlight="highlighted = index"
        @choose="runAt(index, false)"
      >
        <!-- Names of objects, saved queries and connections: data. -->
        <HighlightedText :text="item.label" :indexes="item.highlights" translate="no" />
        <template v-if="item.subtitle" #trailing>
          <span class="text-text-3 max-w-60 truncate text-xs">{{ item.subtitle }}</span>
        </template>
      </PaletteItem>
    </PaletteGroup>
    <template #empty>
      <p
        v-if="flat.length === 0"
        class="text-text-2 p-4 text-center text-sm"
        data-testid="openAnything.empty"
      >
        {{ t('openAnything.empty') }}
      </p>
    </template>
  </PaletteFrame>
</template>
