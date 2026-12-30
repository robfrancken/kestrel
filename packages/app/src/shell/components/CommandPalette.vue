<script setup lang="ts">
import type { ResolvedEnvironment } from '@suite/contracts';
import { CommonBadge } from '@suite/ui-kit';
import { computed, shallowRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { brandAppletName } from '#app/shared/applet-name';
import EnvironmentBadge from '#app/shared/components/EnvironmentBadge.vue';
import { inProjectScope, useProjectScope } from '#app/shared/composables/project-scope';
import { switchProjectFirst } from '#app/shared/composables/switch-project';
import { errorText } from '#app/shared/error-text';
import { commandTitle, rankCommands, rankVerbs, type Translate } from '#app/services/commands';
import { fuzzyMatch } from '#app/services/fuzzy';
import HighlightedText from '#app/shared/components/palette/HighlightedText.vue';
import PaletteFrame from '#app/shared/components/palette/PaletteFrame.vue';
import PaletteGroup from '#app/shared/components/palette/PaletteGroup.vue';
import PaletteItem from '#app/shared/components/palette/PaletteItem.vue';
import type { PaletteHint, PaletteScope } from '#app/shared/components/palette/types';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useEnvironmentCue } from '../cue';
import type { CommandReason, SearchItem, SearchSourceDefinition } from '../types';
import { useShellInternal } from '../use-shell';

// The command palette (WP 0.4 item 7; UI design pass v2, board ShellPalette): fuzzy search over every available
// command, then its keywords, with shortcuts, and over the things features let Search find by name (databases, sites,
// scratchpads, Servers). A Project is a workspace (UI design pass principle 9, UI-19): the window's Project's things
// come first, under Go to; another Project's (or, in a Project, those in none) come under In other projects, and
// choosing one switches the window's Project first, with a toast. Arrow keys move, Enter runs, Escape closes; a query
// starting with ">" asks for commands only. The applets' commands are one group, Actions, each with its applet's icon and its category on the right, once
// per run of one category (calm-UI pass 20); the shell's own keep their groups (Window, Tabs, View…). With labs.projects on and a Project active, the
// Project's verbs come first in Actions (suite principles §5.4), with the environment they act in: a verb runs with the
// window's Project and environment, and a verb whose link the environment lacks offers the link step instead. It draws
// on the shared palette frame (design-language design §3 item 6); its scope pill names the Project environment the
// verbs act on, else the window's environment cue.
const shell = useShellInternal();
const cue = useEnvironmentCue();
const i18n = useI18n();
const { t } = i18n;
const query = shallowRef('');
/** What the matching sees: the query without a leading ">", which only asks for commands. */
const search = computed(() => query.value.replace(/^\s*>\s*/, ''));
const commandsOnly = computed(() => /^\s*>/.test(query.value));
const projectScope = useProjectScope();
const highlighted = shallowRef(0);
/** The window's Project environment and its links, fetched when the palette opens. */
const scope = shallowRef<ResolvedEnvironment | null>(null);

const label: Translate = (key, params) => (i18n.te(key) ? (params ? t(key, params) : t(key)) : key);

interface Entry {
  key: string;
  testId: string;
  title: string;
  /** The matched characters of `title`, for highlighting. */
  matched: readonly number[];
  /** The command's own title under a verb. */
  detail: string | null;
  icon: Component | undefined;
  /** The applet whose accent tints the tile; null for the shell's own. */
  applet: string | null;
  /** Grey words on the right: the command's category. */
  note: string | null;
  /** The environment a verb acts in, as a badge on the right. */
  environment: boolean;
  /** The Project another Project's thing belongs to, as a chip on the right; choosing it switches there. */
  elsewhere: string | null;
  /** For the shortcut hint. */
  commandId: string | null;
  run(): void;
}

const failed = (title: string) => (error: unknown) =>
  shell.toasts.show({
    kind: 'error',
    title,
    reason: error instanceof Error ? errorText(error, shell.featureContext.i18n) : String(error),
  });

const verbEntries = computed((): Entry[] => {
  const current = scope.value;
  if (!shell.palette.value || current === null) return [];
  const where = { project: current.project.name, environment: current.environment.name };
  const envelope = { projectId: current.project.id, environmentKey: current.environment.key, payload: {} };
  return rankVerbs(shell.commands.verbs(), search.value, label).map(({ command, phrase, argument }) => {
    const needs = command.verb?.needs;
    const title = commandTitle(command, label);
    if (needs && !current.links.some((l) => l.applet === needs.applet && l.kind === needs.kind))
      return {
        key: `link:${command.id}`,
        testId: `shell.palette.linkStep.${command.id}`,
        title: t('shell.palette.linkStep', { kind: needs.kind, ...where }),
        matched: [],
        detail: phrase,
        icon: command.icon,
        applet: shell.commands.appletOf(command.id),
        note: null,
        environment: true,
        elsewhere: null,
        commandId: null,
        run: () =>
          void shell.commands
            .execute('projects.showOverview', {
              projectId: envelope.projectId,
              environmentKey: envelope.environmentKey,
            })
            .catch(failed(title)),
      };
    return {
      key: `verb:${command.id}`,
      testId: `shell.palette.verb.${command.id}`,
      title: argument
        ? `${phrase} ${argument}`
        : command.verb?.argument
          ? t('shell.palette.argument', { phrase, placeholder: label(command.verb.argument.placeholder) })
          : phrase,
      matched: argument ? [] : (fuzzyMatch(phrase, search.value)?.indexes ?? []),
      detail: title,
      icon: command.icon,
      applet: shell.commands.appletOf(command.id),
      note: null,
      environment: true,
      elsewhere: null,
      // A verb shows from any applet, but its keys run it only in its own (⇧⌘D is row detail's in the database
      // applet and Deploy's in the deploy applet): its shortcut shows only where the keys run it.
      commandId: shell.commands.enabled(command.id) ? command.id : null,
      run: () =>
        void shell.commands
          .execute(command.id, argument ? { ...envelope, query: argument } : envelope)
          .catch(failed(title)),
    };
  });
});

/** One thing Search found, with its source. */
interface Found {
  source: SearchSourceDefinition;
  item: SearchItem;
}
/** The sources' things, read when the palette opens. */
const found = shallowRef<readonly Found[]>([]);
/** The Projects' names, for the In other projects chips. */
const projectNames = shallowRef<ReadonlyMap<string, string>>(new Map());

async function loadItems(): Promise<void> {
  const lists = await Promise.all(
    [...shell.search.sources.values()].map((source) =>
      source
        .items()
        .then((items) => items.map((item) => ({ source, item })))
        .catch(() => []),
    ),
  );
  const projects = shell.settings.settings['labs.projects']
    ? await shell.core.client.projects.list().catch(() => [])
    : [];
  if (!shell.palette.value) return;
  found.value = lists.flat();
  projectNames.value = new Map(projects.map((project) => [project.id, project.name]));
}

/** How many of each group show: the best matches. */
const GO_TO_SHOWN = 6;
const ELSEWHERE_SHOWN = 4;

/** The things that match a typed query: the window's Project's (Go to), then the rest (In other projects). */
const itemEntries = computed((): { here: Entry[]; elsewhere: Entry[] } => {
  const text = search.value.trim();
  if (!shell.palette.value || commandsOnly.value || text === '') return { here: [], elsewhere: [] };
  const scope = projectScope.value;
  const ranked = found.value
    .map((each) => ({ ...each, match: fuzzyMatch(each.item.title, text) }))
    .filter((each) => each.match !== null)
    .sort(
      (a, b) => (b.match?.score ?? 0) - (a.match?.score ?? 0) || a.item.title.localeCompare(b.item.title),
    );
  const entry = ({ source, item, match }: (typeof ranked)[number], here: boolean): Entry => {
    const target = item.projectIds[0] ?? null;
    const key = `${source.id}.${item.id}`;
    return {
      key: `${here ? 'goTo' : 'elsewhere'}:${key}`,
      testId: `shell.palette.${here ? 'goTo' : 'elsewhere'}.${key}`,
      title: item.title,
      matched: match?.indexes ?? [],
      detail: null,
      icon: source.icon,
      applet: source.applet,
      note: here ? brandAppletName(source.applet) : null,
      environment: false,
      elsewhere: here
        ? null
        : target === null
          ? t('shell.palette.noProject')
          : (projectNames.value.get(target) ?? ''),
      commandId: null,
      run: here
        ? () => void Promise.resolve(item.open()).catch(failed(item.title))
        : () =>
            void switchProjectFirst(shell.featureContext, target, item.title)
              .then(() => item.open())
              .catch(failed(item.title)),
    };
  };
  const here = ranked.filter((each) => inProjectScope(scope, each.item.projectIds));
  const elsewhere = ranked.filter((each) => !inProjectScope(scope, each.item.projectIds));
  return {
    here: here.slice(0, GO_TO_SHOWN).map((each) => entry(each, true)),
    elsewhere: elsewhere.slice(0, ELSEWHERE_SHOWN).map((each) => entry(each, false)),
  };
});

const matches = computed(() =>
  shell.palette.value ? rankCommands(shell.commands.paletteCommands(), search.value, label) : [],
);

const groups = computed(() => {
  const actions = t('shell.palette.group.actions');
  // Go to, then Actions (the verbs, then the applets' commands), then In other projects, then the shell's own groups.
  const byCategory = new Map<string, Entry[]>([
    [t('shell.palette.group.goTo'), itemEntries.value.here],
    [actions, [...verbEntries.value]],
    [t('shell.palette.group.otherProjects'), itemEntries.value.elsewhere],
  ]);
  for (const { command, title, category } of matches.value) {
    const applet = shell.commands.appletOf(command.id);
    const entry: Entry = {
      key: command.id,
      testId: `shell.palette.item.${command.id}`,
      title,
      matched: fuzzyMatch(title, search.value)?.indexes ?? [],
      detail: null,
      icon: command.icon,
      applet,
      note: applet === null ? null : category || null,
      environment: false,
      elsewhere: null,
      commandId: command.id,
      run: () => void shell.commands.run(command.id, undefined, 'palette').catch(failed(title)),
    };
    const group = applet === null ? category : actions;
    byCategory.set(group, [...(byCategory.get(group) ?? []), entry]);
  }
  let index = 0;
  return [...byCategory.entries()]
    .filter(([, items]) => items.length > 0)
    .map(([category, items]) => ({
      category,
      // A run of commands from one category names it once, on its first row (calm-UI pass 20).
      items: items.map((item, i) => ({
        ...item,
        note: item.note !== null && item.note === items[i - 1]?.note ? null : item.note,
        index: index++,
      })),
    }));
});
const flat = computed(() => groups.value.flatMap((g) => g.items));

/** A command's `whyNot`, translated: its params are i18n keys too (a command's title, say). */
function reasonText(reason: CommandReason): string {
  if (typeof reason === 'string') return t(reason);
  return t(
    reason.key,
    Object.fromEntries(Object.entries(reason.params).map(([name, key]) => [name, t(key)])),
  );
}

/** How many matching commands that are off the palette names when nothing matches. */
const UNAVAILABLE_SHOWN = 5;
/**
 * With nothing to run, the matching commands that are off and why (UI clarity audit 2, item 33): another applet's
 * names its applet; one whose `when` fails gives its `whyNot`, else says it isn't available right now. None of them
 * runs.
 */
const unavailable = computed(() => {
  if (!shell.palette.value || search.value.trim() === '' || flat.value.length > 0) return [];
  const off = shell.commands.unavailableCommands();
  const byId = new Map(off.map((entry) => [entry.command.id, entry]));
  return rankCommands(
    off.map(({ command }) => command),
    search.value,
    label,
  )
    .slice(0, UNAVAILABLE_SHOWN)
    .map(({ command, title }) => {
      const entry = byId.get(command.id);
      const applet = shell.registry.applets.find((a) => a.id === entry?.applet);
      const reason = applet
        ? t('shell.palette.onlyIn', { applet: t(applet.title) })
        : reasonText(entry?.reason ?? 'shell.palette.off');
      return { id: command.id, title, reason, elsewhere: applet !== undefined };
    });
});
/**
 * The line over them (the hunt of 2026-11-17): when every one listed is another applet's, it introduces them rather
 * than saying nothing here matches above commands that do; with this applet's own that are off, it says none runs.
 */
const emptyLine = computed(() =>
  unavailable.value.length === 0
    ? 'shell.palette.empty'
    : unavailable.value.every((item) => item.elsewhere)
      ? 'shell.palette.emptyElsewhere'
      : 'shell.palette.emptyHere',
);
const activeId = computed(() => {
  const item = flat.value[highlighted.value];
  return item ? `shell-palette-${item.index}` : undefined;
});
/** The Project environment the verbs act on, else the window's environment (design-language design §3 item 6). */
const paletteScope = computed((): PaletteScope | null => {
  const current = scope.value;
  if (current)
    return {
      tag: current.environment.tag,
      label: t('shell.palette.scope', {
        project: current.project.name,
        environment: current.environment.name,
      }),
    };
  return cue.value ? { tag: cue.value.tag, label: cue.value.label } : null;
});
/** The keys the palette answers: move, open (while something is highlighted) and ">" for commands only. */
const hints = computed((): PaletteHint[] => [
  { keys: '↑ ↓', label: t('shell.palette.hint.move'), testid: 'shell.palette.hint.move' },
  ...(activeId.value
    ? [{ keys: '↵', label: t('shell.palette.hint.run'), testid: 'shell.palette.hint.run' }]
    : []),
  { keys: '>', label: t('shell.palette.hint.commands'), testid: 'shell.palette.hint.commands' },
]);

/** The window's Project and environment, when labs.projects is on and one is active. */
async function loadScope(): Promise<void> {
  const active = shell.workspace.activeProject;
  if (!shell.settings.settings['labs.projects'] || active === null) return;
  try {
    const resolved = await shell.core.client.projects.resolve({
      projectId: active.projectId,
      environmentKey: active.environmentKey,
    });
    if (shell.palette.value) scope.value = resolved;
  } catch {
    // A Project that is gone or unreadable: the palette shows plain commands.
  }
}

watch(query, () => (highlighted.value = 0));
watch(
  () => shell.palette.value,
  (open) => {
    scope.value = null;
    found.value = [];
    if (open) {
      query.value = '';
      highlighted.value = 0;
      shell.context.set('focus', 'palette');
      void loadScope();
      void loadItems();
    } else if (shell.context.get('focus') === 'palette') shell.context.set('focus', 'other');
  },
);

function run(index: number): void {
  const item = flat.value[index];
  if (!item) return;
  shell.palette.value = false;
  item.run();
}

function onKeydown(event: KeyboardEvent): void {
  const count = flat.value.length;
  if (event.key === 'ArrowDown' && count > 0) highlighted.value = (highlighted.value + 1) % count;
  else if (event.key === 'ArrowUp' && count > 0) highlighted.value = (highlighted.value - 1 + count) % count;
  else if (event.key === 'Enter') run(highlighted.value);
  else return;
  event.preventDefault();
}
</script>

<template>
  <PaletteFrame
    v-model:open="shell.palette.value"
    v-model:query="query"
    :title="t('shell.palette.title')"
    :placeholder="t('shell.palette.placeholder')"
    :scope="paletteScope"
    :hints="hints"
    list-id="shell-palette-list"
    :active-descendant="activeId"
    testid="shell.palette"
    @keydown="onKeydown"
  >
    <PaletteGroup v-for="group in groups" :key="group.category" :label="group.category">
      <PaletteItem
        v-for="item in group.items"
        :id="`shell-palette-${item.index}`"
        :key="item.key"
        :selected="item.index === highlighted"
        :icon="item.icon"
        :subtitle="item.detail"
        :data-testid="item.testId"
        @highlight="highlighted = item.index"
        @choose="run(item.index)"
      >
        <HighlightedText :text="item.title" :indexes="item.matched" />
        <template
          v-if="item.commandId || item.note || item.elsewhere !== null || (item.environment && scope)"
          #trailing
        >
          <span v-if="item.note" class="text-text-3 text-xs">{{ item.note }}</span>
          <template v-if="item.elsewhere !== null">
            <span v-if="item.elsewhere" class="text-text-3 text-xs" translate="no">{{ item.elsewhere }}</span>
            <CommonBadge tone="neutral" :dot="false">{{ t('shell.palette.switchesProject') }}</CommonBadge>
          </template>
          <EnvironmentBadge
            v-if="item.environment && scope"
            :environment="scope.environment.tag"
            :label="scope.environment.name"
          />
          <ShortcutHint v-if="item.commandId" :command-id="item.commandId" />
        </template>
      </PaletteItem>
    </PaletteGroup>
    <template #empty>
      <p
        v-if="flat.length === 0"
        class="text-text-2 p-4 text-center text-sm"
        data-testid="shell.palette.empty"
      >
        {{ t(emptyLine) }}
      </p>
      <div
        v-for="item in unavailable"
        :key="item.id"
        role="option"
        aria-selected="false"
        aria-disabled="true"
        class="text-text-3 flex items-baseline gap-2 px-3 py-1.5 text-sm"
        :data-testid="`shell.palette.hidden.${item.id}`"
      >
        <span class="text-text-2 truncate">{{ item.title }}</span>
        <span class="shrink-0 text-xs">{{ item.reason }}</span>
      </div>
    </template>
  </PaletteFrame>
</template>
