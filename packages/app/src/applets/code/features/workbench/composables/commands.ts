import { FilePlus, FolderOpen, Pencil, Trash2, Upload, X } from '@lucide/vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { personalRef, useScratchpadsStore, type ScratchpadRef } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import type { TargetChoice } from '../stores/targets';
import { attempt, workbench } from './context';
import { initialTarget, targetKey } from './target';

// The workbench's scratchpad commands (run-code design §6 "Sidebar", §8 hand-offs). They act on the scratchpad in
// their args, else on the one shown. The code applet scopes them all.

/** code.newScratchpad's payload (the hand-off catalogue's): code and a name to start with, and a safety level. */
export interface NewScratchpadPayload {
  code?: string;
  name?: string;
  level?: 'readOnly' | 'dryRun' | 'write';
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

/** The level a hand-off asks for, as the rollback toggle has it: a dry run (or read-only) rolls back. */
function rollbackFor(
  level: NewScratchpadPayload['level'],
  target: TargetChoice,
): Pick<WorkbenchTab, 'rollback'> {
  return level === undefined ? {} : { rollback: { on: level !== 'write', for: targetKey(target) } };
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
  // A hand-off's environment, else where the tab would start; fixed when the hand-off sets a level for it.
  const target: TargetChoice | undefined =
    projectId !== undefined && environmentKey !== undefined
      ? { kind: 'environment', projectId, environmentKey }
      : payload.level === undefined
        ? undefined
        : initialTarget(ref);
  await attempt('code.error.open', () =>
    useWorkbenchTabsStore().open(ref, {
      title: created.name,
      ...(target ? { target, ...rollbackFor(payload.level, target) } : {}),
    }),
  );
}

/**
 * Opens a scratchpad: `{ ref }` from the sidebar, or a hand-off's envelope whose targetId is a personal scratchpad
 * (link kind code/scratchpad); an envelope's environment becomes the tab's target.
 */
export async function openScratchpad(args: { ref: ScratchpadRef } | HandoffArgs): Promise<void> {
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
      run: (args) => openScratchpad(args as { ref: ScratchpadRef } | HandoffArgs),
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
      when: () => useWorkbenchTabsStore().active !== null,
      run: async (args) => {
        const tabs = useWorkbenchTabsStore();
        const id = (args as { tabId?: string } | undefined)?.tabId ?? tabs.activeId;
        if (id !== null) await attempt('code.error.close', () => tabs.close(id));
      },
    },
  ];
}
