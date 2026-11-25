import type { CodeRunSummary, CodeScratchpadRef } from '@suite/contracts';
import { History, ScrollText } from '@lucide/vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { markdownFileName, runMarkdown, type MarkdownContext } from '../markdown';
import { useHistoryStore } from '../stores/history';
import { useScratchpadsStore } from '../stores/scratchpads';
import { useWorkbenchTabsStore } from '../stores/tabs';
import { newScratchpad } from './commands';
import { attempt, workbench } from './context';

// Query-lens design §6.1 and §6.3: what the History panel and the run view do with a stored run (Restore code, Copy
// and Save as Markdown, Delete, Clear history, Open as scratchpad), and the commands code.openRun (a stored run in a tab
// of its own, which timeline entries and the palette reach) and code.showRunLog (the Project timeline's code entries).

const TIMELINE = 'shell.openTimeline';

/** The run's time as the panel and the tabs show it. */
export const runTimeLabel = (startedAt: string): string =>
  new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' }).format(
    new Date(startedAt),
  );

/** The run's time of day, in runTimeLabel's clock, where the day is shown apart (Past runs' day cards). */
export const runClockLabel = (startedAt: string): string =>
  new Intl.DateTimeFormat(undefined, { timeStyle: 'medium' }).format(new Date(startedAt));

/**
 * Where a run ran, as History and Past runs name it: its environment, else, for a run in no Project (labelled 'local' by
 * the core's targets.ts), Plain PHP as the Runs in pill says, else the core's target label.
 */
export const runPlace = (run: CodeRunSummary, t: (key: string) => string): string =>
  run.environment?.name ?? (run.target === 'local' ? t('code.target.pill.plain') : run.target);

/** Puts the run's code back in the scratchpad's editor, as one edit ⌘Z undoes. */
export async function restoreCode(ref: CodeScratchpadRef, runId: string): Promise<void> {
  const record = await attempt('code.history.error.load', () => useHistoryStore().get(runId));
  if (record) useScratchpadsStore().editCode(ref, record.code);
}

/** A component's translate function: the Markdown's counts need its plurals, which the feature context's lacks. */
type Translate = MarkdownContext['t'];

/** The stored run as Markdown, named for its scratchpad. */
async function markdownOf(runId: string, scratchpadName: string, t: Translate) {
  const record = await attempt('code.history.error.load', () => useHistoryStore().get(runId));
  if (!record) return null;
  const slowMs = useSettingsStore().settings['code.lens.slowQueryMs'];
  const { markdown } = runMarkdown(record, { scratchpadName, slowMs, t });
  return { markdown, fileName: markdownFileName(scratchpadName, record.startedAt) };
}

export async function copyMarkdown(runId: string, scratchpadName: string, t: Translate): Promise<void> {
  const ctx = workbench();
  const built = await markdownOf(runId, scratchpadName, t);
  if (!built) return;
  await ctx.platform.clipboard.writeText(built.markdown);
  ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('code.history.copied') });
}

/**
 * Save as Markdown…: the path comes from main's save dialog (a typed path in a browser, which has none), and the core
 * writes only `.md` files of at most 5 MB there. A cancelled dialog does nothing.
 */
export async function saveMarkdown(runId: string, scratchpadName: string, t: Translate): Promise<void> {
  const ctx = workbench();
  const built = await markdownOf(runId, scratchpadName, t);
  if (!built) return;
  const title = ctx.i18n.t('code.history.saveTitle');
  const path = ctx.platform.isElectron
    ? await ctx.platform.saveFile({
        title,
        defaultPath: built.fileName,
        filters: [{ name: ctx.i18n.t('code.history.markdownFilter'), extensions: ['md'] }],
        // The core writes only the path picked here.
        grant: true,
      })
    : ((
        await ctx.dialogs.prompt({
          title,
          label: ctx.i18n.t('code.history.savePath'),
          confirmLabel: ctx.i18n.t('code.history.saveConfirm'),
          initial: built.fileName,
        })
      )?.trim() ?? null);
  if (!path) return;
  const saved = await attempt('code.history.error.save', async () => {
    await ctx.core.code.exportMarkdown({ path, markdown: built.markdown });
    return true;
  });
  if (saved) ctx.toasts.show({ kind: 'success', title: ctx.i18n.t('code.history.saved') });
}

export async function deleteRun(ref: CodeScratchpadRef, run: CodeRunSummary): Promise<void> {
  const ctx = workbench();
  const confirmed = await ctx.dialogs.confirm({
    title: ctx.i18n.t('code.history.delete.title', { time: runTimeLabel(run.startedAt) }),
    message: ctx.i18n.t('code.history.delete.message'),
    confirmLabel: ctx.i18n.t('code.history.delete.confirm'),
    destructive: true,
  });
  if (confirmed) await attempt('code.history.error.delete', () => useHistoryStore().remove(ref, run.runId));
}

export async function clearHistory(ref: CodeScratchpadRef, scratchpadName: string): Promise<void> {
  const ctx = workbench();
  const confirmed = await ctx.dialogs.confirm({
    title: ctx.i18n.t('code.history.clear.title', { name: scratchpadName }),
    message: ctx.i18n.t('code.history.clear.message'),
    confirmLabel: ctx.i18n.t('code.history.clear.confirm'),
    destructive: true,
  });
  if (confirmed) await attempt('code.history.error.clear', () => useHistoryStore().clear(ref));
}

/** Open as scratchpad: a personal scratchpad with the run's code, in the run's Project and environment. */
export async function openAsScratchpad(runId: string): Promise<void> {
  const record = await attempt('code.history.error.load', () => useHistoryStore().get(runId));
  if (!record) return;
  await newScratchpad({
    ...(record.projectId === null ? {} : { projectId: record.projectId }),
    ...(record.projectId !== null && record.environment ? { environmentKey: record.environment.key } : {}),
    payload: { code: record.code },
  });
}

/** Shows a stored run read-only in a tab of its own (the tab says when a run isn't in the history any more). */
export async function openRun(runId: string): Promise<void> {
  const ctx = workbench();
  const record = await useHistoryStore()
    .get(runId)
    .catch(() => null);
  const title = record ? runTimeLabel(record.startedAt) : ctx.i18n.t('code.runView.unknownTitle');
  await useWorkbenchTabsStore().openRun(runId, ctx.i18n.t('code.runView.tabTitle', { time: title }));
}

/** Run log: the Project timeline, filtered to the code applet's entries; hidden without the shell's timeline. */
export function canShowRunLog(): boolean {
  return workbench().commands.exists(TIMELINE);
}

export async function showRunLog(projectId: string): Promise<void> {
  const args: HandoffArgs = { projectId, payload: { filter: { applet: 'code' } } };
  await workbench().commands.execute(TIMELINE, args);
}

export function historyCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'code.openRun',
      title: 'code.command.openRun',
      category: 'code.category',
      icon: History,
      // From the palette it asks for the run's id.
      run: async (args) => {
        const ctx = workbench();
        const runId =
          (args as { runId?: string } | undefined)?.runId ??
          (
            await ctx.dialogs.prompt({
              title: ctx.i18n.t('code.runView.promptTitle'),
              label: ctx.i18n.t('code.runView.promptLabel'),
              confirmLabel: ctx.i18n.t('code.runView.promptConfirm'),
            })
          )?.trim();
        if (runId) await openRun(runId);
      },
    },
    {
      id: 'code.showRunLog',
      title: 'code.command.showRunLog',
      category: 'code.category',
      icon: ScrollText,
      when: (c) => c.commandExists(TIMELINE) && useScratchpadsStore().projectId !== null,
      run: async (args) => {
        const projectId =
          (args as { projectId?: string } | undefined)?.projectId ?? useScratchpadsStore().projectId;
        if (projectId !== null) await showRunLog(projectId);
      },
    },
  ];
}
