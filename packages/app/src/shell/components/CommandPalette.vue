<script setup lang="ts">
import type { ResolvedEnvironment } from '@suite/contracts';
import {
  CommonDialog,
  CommonDialogContent,
  CommonDialogDescription,
  CommonDialogTitle,
  CommonInput,
} from '@suite/ui-kit';
import { computed, shallowRef, useTemplateRef, watch, type Component } from 'vue';
import { useI18n } from 'vue-i18n';

import { rankVerbs } from '#app/services/commands';
import { fuzzyMatch } from '#app/services/fuzzy';
import ShortcutHint from '#app/shared/components/ShortcutHint.vue';
import { useActiveOptionInView } from '#app/shared/composables/listbox';
import { useShellInternal } from '../use-shell';

// The command palette (WP 0.4 item 7): fuzzy search over every available command, grouped by category, with
// shortcuts. Arrow keys move, Enter runs, Escape closes. With labs.projects on and a Project active, a scope chip and
// the Project's verbs come first (suite principles §5.4): a verb runs with the window's Project and environment, and a
// verb whose link the environment lacks offers the link step instead.
const shell = useShellInternal();
const i18n = useI18n();
const { t } = i18n;
const query = shallowRef('');
const highlighted = shallowRef(0);
/** The window's Project environment and its links, fetched when the palette opens. */
const scope = shallowRef<ResolvedEnvironment | null>(null);

const label = (key: string): string => (i18n.te(key) ? t(key) : key);

interface Entry {
  key: string;
  testId: string;
  title: string;
  /** The command's own title next to a verb. */
  detail: string | null;
  icon: Component | undefined;
  /** For the shortcut hint. */
  commandId: string | null;
  run(): void;
}

const failed = (title: string) => (error: unknown) =>
  shell.toasts.show({
    kind: 'error',
    title,
    description: error instanceof Error ? error.message : String(error),
  });

const verbEntries = computed((): Entry[] => {
  const current = scope.value;
  if (!shell.palette.value || current === null) return [];
  const where = { project: current.project.name, environment: current.environment.name };
  const envelope = { projectId: current.project.id, environmentKey: current.environment.key, payload: {} };
  return rankVerbs(shell.commands.verbs(), query.value, label).map(({ command, phrase, argument }) => {
    const needs = command.verb?.needs;
    const title = label(command.title);
    if (needs && !current.links.some((l) => l.applet === needs.applet && l.kind === needs.kind))
      return {
        key: `link:${command.id}`,
        testId: `shell.palette.linkStep.${command.id}`,
        title: t('shell.palette.linkStep', { kind: needs.kind, ...where }),
        detail: phrase,
        icon: command.icon,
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
      detail: title,
      icon: command.icon,
      commandId: command.id,
      run: () =>
        void shell.commands
          .execute(command.id, argument ? { ...envelope, query: argument } : envelope)
          .catch(failed(title)),
    };
  });
});

const matches = computed(() => {
  if (!shell.palette.value) return [];
  return shell.commands
    .paletteCommands()
    .flatMap((command) => {
      const category = command.category ? label(command.category) : '';
      const title = label(command.title);
      const match = fuzzyMatch(`${category} ${title}`, query.value) ?? fuzzyMatch(title, query.value);
      return match ? [{ command, title, category, score: match.score }] : [];
    })
    .sort((a, b) =>
      query.value === ''
        ? a.category.localeCompare(b.category) || a.title.localeCompare(b.title)
        : b.score - a.score,
    );
});

const groups = computed(() => {
  const byCategory = new Map<string, Entry[]>();
  if (verbEntries.value.length > 0) byCategory.set(t('shell.palette.verbs'), verbEntries.value);
  for (const { command, title, category } of matches.value) {
    const entry: Entry = {
      key: command.id,
      testId: `shell.palette.item.${command.id}`,
      title,
      detail: null,
      icon: command.icon,
      commandId: command.id,
      run: () => void shell.commands.run(command.id, undefined, 'palette').catch(failed(title)),
    };
    byCategory.set(category, [...(byCategory.get(category) ?? []), entry]);
  }
  let index = 0;
  return [...byCategory.entries()].map(([category, items]) => ({
    category,
    items: items.map((item) => ({ ...item, index: index++ })),
  }));
});
const flat = computed(() => groups.value.flatMap((g) => g.items));
const activeId = computed(() => {
  const item = flat.value[highlighted.value];
  return item ? `shell-palette-${item.index}` : undefined;
});
const { pointerMoved } = useActiveOptionInView(useTemplateRef<HTMLElement>('list'), activeId);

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
    if (open) {
      query.value = '';
      highlighted.value = 0;
      shell.context.set('focus', 'palette');
      void loadScope();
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

function hover(event: MouseEvent, index: number): void {
  if (pointerMoved(event)) highlighted.value = index;
}
</script>

<template>
  <CommonDialog :open="shell.palette.value" @update:open="(open: boolean) => (shell.palette.value = open)">
    <CommonDialogContent
      class="top-24 translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-lg"
      :show-close-button="false"
      data-testid="shell.palette"
    >
      <CommonDialogTitle class="sr-only">{{ t('shell.palette.title') }}</CommonDialogTitle>
      <CommonDialogDescription class="sr-only">{{ t('shell.palette.placeholder') }}</CommonDialogDescription>
      <div
        v-if="scope"
        class="text-muted-foreground flex items-center gap-2 border-b px-3 py-1.5 text-xs"
        :aria-label="
          t('shell.palette.scopeLabel', { project: scope.project.name, environment: scope.environment.name })
        "
        data-testid="shell.palette.scope"
      >
        <span
          class="size-2 shrink-0 rounded-full"
          :style="{ background: `var(--env-${scope.environment.tag})` }"
          aria-hidden="true"
        />
        <span class="truncate">{{
          t('shell.palette.scope', { project: scope.project.name, environment: scope.environment.name })
        }}</span>
      </div>
      <CommonInput
        v-model="query"
        class="rounded-none border-0 border-b shadow-none focus-visible:ring-0"
        :placeholder="t('shell.palette.placeholder')"
        role="combobox"
        aria-expanded="true"
        :aria-label="t('shell.palette.title')"
        aria-controls="shell-palette-list"
        :aria-activedescendant="activeId"
        data-testid="shell.palette.input"
        @keydown="onKeydown"
      />
      <div
        id="shell-palette-list"
        ref="list"
        role="listbox"
        class="max-h-80 overflow-y-auto p-1"
        data-testid="shell.palette.list"
      >
        <p
          v-if="flat.length === 0"
          class="text-muted-foreground p-4 text-center text-sm"
          data-testid="shell.palette.empty"
        >
          {{ t('shell.palette.empty') }}
        </p>
        <div v-for="group in groups" :key="group.category" role="group" :aria-label="group.category">
          <div v-if="group.category" class="text-muted-foreground px-2 pt-2 pb-1 text-xs">
            {{ group.category }}
          </div>
          <div
            v-for="item in group.items"
            :id="`shell-palette-${item.index}`"
            :key="item.key"
            role="option"
            :aria-selected="item.index === highlighted"
            class="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm"
            :class="item.index === highlighted ? 'bg-accent text-accent-foreground' : ''"
            :data-testid="item.testId"
            @mousemove="hover($event, item.index)"
            @click="run(item.index)"
          >
            <component :is="item.icon" v-if="item.icon" class="size-4" />
            <span class="truncate">{{ item.title }}</span>
            <span v-if="item.detail" class="text-muted-foreground truncate text-xs">{{ item.detail }}</span>
            <ShortcutHint v-if="item.commandId" class="ml-auto" :command-id="item.commandId" />
          </div>
        </div>
      </div>
    </CommonDialogContent>
  </CommonDialog>
</template>
