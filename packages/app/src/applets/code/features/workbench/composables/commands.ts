import type { CodeRunLevel, CodeScratchpadRef } from '@suite/contracts';
import { FilePlus, FolderOpen, Pencil, Trash2, Upload, X } from '@lucide/vue';
import { nextTick } from 'vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { personalRef, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import { attempt, workbench } from './context';
import { defaultLevel } from './levels';
import { environmentPolicy, initialTarget, targetKey } from './target';

// The workbench's scratchpad commands (run-code design §6 "Sidebar", §8 hand-offs). They act on the scratchpad in
// their args, else on the one shown. The code applet scopes them all.

/**
 * code.newScratchpad's payload (the hand-off catalogue's): code and a name to start with, a safety level, and a site
 * to run in (a branch site's "Tinker here", local sites design §6.3).
 */
export interface NewScratchpadPayload {
  code?: string;
  name?: string;
  level?: CodeRunLevel;
  siteId?: string;
}

/** The shown tab's personal scratchpad id, or null. */
function shownPersonal(): string | null {
  const ref = useWorkbenchTabsStore().active?.ref;
  return ref?.source === 'personal' ? ref.scratchpadId : null;
}

const idArg = (args: unknown): string | null => (args as { id?: string } | undefined)?.id ?? shownPersonal();

/** A scratchpad's name for a dialog: the list's, else its tab's. */
function nameOf(id: string): string {
  return useScratchpadsStore().title(personalRef(id)) || (useWorkbenchTabsStore().active?.title ?? '');
}

/** The levels, safest first. */
const SAFEST_FIRST: readonly CodeRunLevel[] = ['readOnly', 'dryRun', 'write'];

/**
 * The level a hand-off asks for, chosen for its target, unless it is less safe than that target's default: a link
 * (code.newScratchpad is one) must never preset Write, or a Dry run, where runs start Read-only. The default is worked
 * out as for Laravel, its strictest; the tab then starts at its own.
 */
async function levelFor(
  level: NewScratchpadPayload['level'],
  target: TargetChoice,
): Promise<Pick<WorkbenchTab, 'level'>> {
  if (level === undefined) return {};
  const { readOnlyByDefault } = await environmentPolicy(target);
  const fallback = defaultLevel({
    readOnlyByDefault,
    inProject: target.kind === 'environment',
    laravel: true,
  });
  return SAFEST_FIRST.indexOf(level) > SAFEST_FIRST.indexOf(fallback)
    ? {}
    : { level: { level, for: targetKey(target) } };
}

export async function newScratchpad(args: HandoffArgs<NewScratchpadPayload>): Promise<void> {
  const { projectId, environmentKey, payload } = args;
  const created = await attempt('code.error.create', () =>
    useScratchpadsStore().create({
      ...(payload.code === undefined ? {} : { code: payload.code }),
      ...(payload.name === undefined ? {} : { name: payload.name }),
      ...(projectId === undefined ? {} : { projectId, environmentKey: environmentKey ?? null }),
    }),
  );
  if (!created) return;
  const ref = personalRef(created.id);
  // A hand-off's site, else its environment, else where the tab would start; fixed when the hand-off sets a level for
  // it. A site runs by its id: the scratchpad keeps the envelope's Project, never runs as its environment.
  const target: TargetChoice | undefined =
    payload.siteId !== undefined
      ? { kind: 'site', siteId: payload.siteId }
      : projectId !== undefined && environmentKey !== undefined
        ? { kind: 'environment', projectId, environmentKey }
        : payload.level === undefined
          ? undefined
          : initialTarget(ref);
  const level = target ? await levelFor(payload.level, target) : {};
  const tabs = useWorkbenchTabsStore();
  const tabId = await attempt('code.error.open', () =>
    tabs.open(ref, {
      title: created.name,
      ...(target ? { target, ...level } : {}),
    }),
  );
  // It was made to be written in, from whichever button or command made it.
  if (tabId !== undefined) tabs.editorFocus = tabId;
}

/**
 * After a tab closes with the focus inside it (its editor, or the tab itself), the focus goes to the tab shown now, or
 * to the start screen's New scratchpad when no tab is left, rather than to the page.
 */
async function refocusAfterClose(): Promise<void> {
  await nextTick();
  const focused = document.activeElement;
  if (focused && focused !== document.body && focused.isConnected) return;
  const activeId = useWorkbenchTabsStore().activeId;
  const next =
    activeId === null
      ? '[data-testid="code.welcome"] [data-testid="shared.emptyState.action"]'
      : `[data-testid="code.tab.${activeId}"]`;
  document.querySelector<HTMLElement>(next)?.focus();
}

/**
 * Opens a scratchpad: `{ ref }` from the sidebar, or a hand-off's envelope whose targetId is a personal scratchpad
 * (link kind code/scratchpad); an envelope's environment becomes the tab's target.
 */
export async function openScratchpad(args: { ref: CodeScratchpadRef } | HandoffArgs): Promise<void> {
  if ('ref' in args) {
    await attempt('code.error.open', () => useWorkbenchTabsStore().open(args.ref));
    return;
  }
  if (args.targetId === undefined) return;
  const target: TargetChoice | undefined =
    args.projectId !== undefined && args.environmentKey !== undefined
      ? { kind: 'environment', projectId: args.projectId, environmentKey: args.environmentKey }
      : undefined;
  await attempt('code.error.open', () =>
    useWorkbenchTabsStore().open(personalRef(args.targetId ?? ''), target ? { target } : {}),
  );
}

async function renameScratchpad(id: string): Promise<void> {
  const ctx = workbench();
  const current = nameOf(id);
  const name = (
    await ctx.dialogs.prompt({
      title: ctx.i18n.t('code.rename.title'),
      label: ctx.i18n.t('code.rename.label'),
      initial: current,
      confirmLabel: ctx.i18n.t('code.rename.confirm'),
    })
  )?.trim();
  if (!name || name === current) return;
  await attempt('code.error.rename', () => useScratchpadsStore().rename(id, name));
}

async function deleteScratchpad(id: string): Promise<void> {
  const ctx = workbench();
  const confirmed = await ctx.dialogs.confirm({
    title: ctx.i18n.t('code.delete.title', { name: nameOf(id) }),
    message: ctx.i18n.t('code.delete.message'),
    confirmLabel: ctx.i18n.t('code.delete.confirm'),
    destructive: true,
  });
  if (!confirmed) return;
  await attempt('code.error.delete', async () => {
    await useScratchpadsStore().remove(id);
    useWorkbenchTabsStore().dropRef(personalRef(id));
  });
}

const inProject = (id: string | null): boolean =>
  id !== null && (useScratchpadsStore().personal(id)?.projectId ?? null) !== null;

export function scratchpadCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'code.newScratchpad',
      title: 'code.command.newScratchpad',
      category: 'code.category',
      icon: FilePlus,
      // "Tinker here" (suite integration §5.5): a scratchpad in an environment, from the Project overview or a link.
      handoff: {
        kinds: 'environment',
        describe: (payload, t) =>
          t(
            (payload as NewScratchpadPayload | undefined)?.code === undefined
              ? 'code.handoff.describe'
              : 'code.handoff.describeWithCode',
          ),
      },
      verb: { phrase: 'code.verb.tinker' },
      run: (args) => newScratchpad(args as HandoffArgs<NewScratchpadPayload>),
    },
    {
      id: 'code.openScratchpad',
      title: 'code.command.openScratchpad',
      category: 'code.category',
      icon: FolderOpen,
      palette: false,
      handoff: { kinds: [{ applet: 'code', kind: 'scratchpad' }] },
      run: (args) => openScratchpad(args as { ref: CodeScratchpadRef } | HandoffArgs),
    },
    {
      id: 'code.renameScratchpad',
      title: 'code.command.renameScratchpad',
      category: 'code.category',
      icon: Pencil,
      when: () => shownPersonal() !== null,
      run: async (args) => {
        const id = idArg(args);
        if (id !== null) await renameScratchpad(id);
      },
    },
    {
      id: 'code.deleteScratchpad',
      title: 'code.command.deleteScratchpad',
      category: 'code.category',
      icon: Trash2,
      when: () => shownPersonal() !== null,
      run: async (args) => {
        const id = idArg(args);
        if (id !== null) await deleteScratchpad(id);
      },
    },
    {
      id: 'code.saveToRepository',
      title: 'code.command.saveToRepository',
      category: 'code.category',
      icon: Upload,
      when: () => inProject(shownPersonal()),
      run: async (args) => {
        const id = idArg(args);
        if (id !== null)
          await attempt('code.error.saveToRepository', () => useScratchpadsStore().saveToRepository(id));
      },
    },
    {
      id: 'code.closeTab',
      title: 'code.command.closeTab',
      category: 'code.category',
      icon: X,
      keybinding: { key: 'Mod+W' },
      when: () => useWorkbenchTabsStore().activeId !== null,
      run: async (args) => {
        const tabs = useWorkbenchTabsStore();
        const id = (args as { tabId?: string } | undefined)?.tabId ?? tabs.activeId;
        if (id !== null && (await attempt('code.error.close', () => tabs.close(id))))
          await refocusAfterClose();
      },
    },
  ];
}
