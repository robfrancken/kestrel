import { FolderOpen, Play, Settings2, Square } from '@lucide/vue';

import { gate } from '#app/shell/gate';
import type { CommandDefinition } from '#app/shell/types';
import { useRunsStore } from '../stores/runs';
import { refKey, useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore, type WorkbenchTab } from '../stores/tabs';
import { useTargetsStore } from '../stores/targets';
import { useWorkbenchUiStore } from '../stores/ui';
import { attempt, workbench } from './context';
import { environmentPolicy, laravelAt, runParams, tabLevel, targetKey, targetOf } from './target';

// Run, Cancel and the target commands (run-code design §6 "Toolbar"). ⌘↵ and ⌘. are the code applet's own (the
// database applet's query keys don't reach here), and work with the focus anywhere in the workbench, the editor
// included.

/** The tab a command acts on: its args' `tabId`, else the one shown. */
function tabOf(args: unknown): WorkbenchTab | null {
  const tabs = useWorkbenchTabsStore();
  const id = (args as { tabId?: string } | undefined)?.tabId ?? tabs.activeId;
  return id === null ? null : (tabs.find(id) ?? null);
}

/** Runs the tab's text where its chip says, at the level its control says (resolved now, not from a stale view). */
export async function runTab(tab: WorkbenchTab): Promise<void> {
  const runs = useRunsStore();
  if (!runs.claim(tab.id)) return;
  try {
    await startRun(tab);
  } finally {
    runs.release(tab.id);
  }
}

/** Switches the tab to Dry run where it runs now, then runs it (the dry-run-first and read-only hints' action). */
export async function dryRunTab(tab: WorkbenchTab): Promise<void> {
  const tabs = useWorkbenchTabsStore();
  tabs.update(tab.id, { level: { level: 'dryRun', for: targetKey(targetOf(tab)) } });
  const updated = tabs.find(tab.id);
  if (updated) await runTab(updated);
}

/** Resolves where and how the tab runs, then starts it (the tab is already claimed). */
async function startRun(tab: WorkbenchTab): Promise<void> {
  const scratchpads = useScratchpadsStore();
  const targets = useTargetsStore();
  const runs = useRunsStore();
  const code =
    scratchpads.text(tab.ref) ?? (await attempt('code.error.load', () => scratchpads.load(tab.ref)));
  if (code === undefined) return;
  const target = targetOf(tab);
  // The toolbar's answers (cached in the targets store), so Run sends the level the toolbar shows.
  const [detected, info, { readOnlyByDefault }] = await Promise.all([
    targets.detect(target).catch(() => null),
    target.kind === 'environment'
      ? targets
          .environments(target.projectId)
          .then((infos) => infos.find((e) => e.environmentKey === target.environmentKey) ?? null)
          .catch(() => null)
      : Promise.resolve(null),
    environmentPolicy(target),
  ]);
  const level = tabLevel(tab, target, { laravel: laravelAt(target, info, detected), readOnlyByDefault });
  await runs.run(tab.id, runParams(code, tab.ref, target, level), { scratchpad: refKey(tab.ref), target });
}

/** "Local folder…": the native folder dialog in the desktop app, a typed path in a browser. */
async function pickFolder(tab: WorkbenchTab): Promise<void> {
  const ctx = workbench();
  const title = ctx.i18n.t('code.target.pickFolder');
  const path = ctx.platform.isElectron
    ? await ctx.platform.openDirectory({ title, grant: 'project' })
    : ((
        await ctx.dialogs.prompt({
          title,
          label: ctx.i18n.t('code.target.folderPath'),
          confirmLabel: ctx.i18n.t('code.target.folderConfirm'),
        })
      )?.trim() ?? null);
  if (path) useWorkbenchTabsStore().update(tab.id, { target: { kind: 'folder', path } });
}

export function runCommands(): CommandDefinition<unknown>[] {
  const runs = (): ReturnType<typeof useRunsStore> => useRunsStore();
  const shown = (): WorkbenchTab | null => useWorkbenchTabsStore().active;
  const hasTab = (): boolean => shown() !== null;
  // Only after hasTab: the shown tab's run is in flight.
  const runningShown = (): boolean => runs().running(shown()!.id);
  return [
    {
      id: 'code.run',
      title: 'code.command.run',
      category: 'code.category',
      icon: Play,
      keybinding: { key: 'Mod+Enter' },
      ...gate([hasTab, 'code.whyNot.noTab'], [() => !runningShown(), 'code.whyNot.running']),
      run: async (args) => {
        const tab = tabOf(args);
        if (tab) await runTab(tab);
      },
    },
    {
      id: 'code.cancel',
      title: 'code.command.cancel',
      category: 'code.category',
      icon: Square,
      keybinding: { key: 'Mod+.' },
      ...gate([hasTab, 'code.whyNot.noTab'], [runningShown, 'code.whyNot.notRunning']),
      run: async (args) => {
        const tab = tabOf(args);
        if (tab) await attempt('code.error.cancel', () => runs().cancel(tab.id));
      },
    },
    {
      id: 'code.pickFolder',
      title: 'code.command.pickFolder',
      category: 'code.category',
      icon: FolderOpen,
      when: () => shown() !== null,
      run: async (args) => {
        const tab = tabOf(args);
        if (tab) await pickFolder(tab);
      },
    },
    {
      id: 'code.configureTarget',
      title: 'code.command.configureTarget',
      category: 'code.category',
      icon: Settings2,
      when: () => {
        const tab = shown();
        return tab !== null && targetOf(tab).kind === 'environment';
      },
      run: (args) => {
        const explicit = args as { projectId?: string; environmentKey?: string } | undefined;
        const tab = tabOf(args);
        const target = tab ? targetOf(tab) : null;
        const place =
          explicit?.projectId !== undefined && explicit.environmentKey !== undefined
            ? { projectId: explicit.projectId, environmentKey: explicit.environmentKey }
            : target?.kind === 'environment'
              ? { projectId: target.projectId, environmentKey: target.environmentKey }
              : null;
        if (place) useWorkbenchUiStore().targetDialog = place;
      },
    },
  ];
}
