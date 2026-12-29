import { CODE_RUN_LEVELS, type CodeRunLevel, type CodeScratchpadRef } from '@suite/contracts';
import { defineStore } from 'pinia';
import { v7 as uuidv7 } from 'uuid';
import { computed, shallowRef, watch } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import { DEFAULT_LAYOUT, plain, useWorkspaceStore } from '#app/shell/stores/workspace';
import { workbench } from '../composables/context';
import { targetKey, targetOf } from '../composables/target';
import { useHistoryStore } from './history';
import { storedRun, useRunsStore } from './runs';
import { refKey, useScratchpadsStore } from './scratchpads';
import type { TargetChoice } from './targets';

// The workbench's tabs (run-code design §6). The shell keeps tabs for the database applet only and leaves a later
// applet's to the applet (WorkspaceState.applets, spec 02 §2.10), so the open scratchpads live here and are saved in
// the window's `applets.code.data`. One tab per scratchpad. Showing another scratchpad, or closing one, saves the
// text it leaves first. Query-lens design §6.1 (C8b): a stored run opens read-only in a tab of its own (code.openRun),
// one per run; those aren't saved, as a stored run can be opened again from where it was found.

export interface WorkbenchTab {
  id: string;
  ref: CodeScratchpadRef;
  /** The scratchpad's name when last seen, so a tab restored before the list loads has one. */
  title: string;
  /** The target chip's choice; unset until the tab has made its first one. */
  target?: TargetChoice;
  /**
   * The safety level as the user (or a hand-off) chose it, and the target (targetKey) it was chosen for: it counts only
   * while the tab still runs there, so it follows the chip and is never carried to another environment.
   */
  level?: { level: CodeRunLevel; for: string };
  /**
   * The editor's share of the editor/result split, in percent, once the user has moved it: kept with the tab like the
   * query tab's, so a tab switch or a reload keeps it (the hunt of 2026-11-18).
   */
  split?: number;
}

/** A stored run, shown read-only (RunView.vue). */
export interface RunViewTab {
  id: string;
  runId: string;
  title: string;
}

interface Saved {
  tabs: WorkbenchTab[];
  activeId: string | null;
}

const isString = (value: unknown): value is string => typeof value === 'string';

function isRef(value: unknown): value is CodeScratchpadRef {
  const ref = value as Record<string, unknown> | null;
  if (typeof ref !== 'object' || ref === null) return false;
  return ref['source'] === 'personal'
    ? isString(ref['scratchpadId'])
    : ref['source'] === 'shared' && isString(ref['projectId']) && isString(ref['fileName']);
}

function isTarget(value: unknown): value is TargetChoice {
  const target = value as Record<string, unknown> | null;
  if (typeof target !== 'object' || target === null) return false;
  switch (target['kind']) {
    case 'environment':
      return isString(target['projectId']) && isString(target['environmentKey']);
    case 'folder':
      return isString(target['path']);
    case 'site':
      return isString(target['siteId']);
    case 'none':
      return true;
    default:
      return false;
  }
}

function isLevel(value: unknown): value is { level: CodeRunLevel; for: string } {
  const level = value as Record<string, unknown> | null;
  return (
    typeof level === 'object' &&
    level !== null &&
    (CODE_RUN_LEVELS as readonly unknown[]).includes(level['level']) &&
    isString(level['for'])
  );
}

/**
 * The editor's share of the editor/result split until the user moves it, and what its panels allow: at least 15 % for
 * the editor and 20 % for the result.
 */
export const DEFAULT_SPLIT = 45;
export const SPLIT_RANGE = { min: 15, max: 80 } as const;

const isSplit = (value: unknown): value is number =>
  typeof value === 'number' && value >= SPLIT_RANGE.min && value <= SPLIT_RANGE.max;

/** The saved tabs, keeping only well-formed ones: the data comes from disk. */
export function parseSaved(data: unknown): Saved {
  const saved = data as { tabs?: unknown; activeId?: unknown } | null;
  const tabs = (Array.isArray(saved?.tabs) ? (saved.tabs as unknown[]) : []).flatMap(
    (value): WorkbenchTab[] => {
      const tab = value as Record<string, unknown> | null;
      if (typeof tab !== 'object' || tab === null || !isString(tab['id']) || !isRef(tab['ref'])) return [];
      return [
        {
          id: tab['id'],
          ref: tab['ref'],
          title: isString(tab['title']) ? tab['title'] : '',
          ...(isTarget(tab['target']) ? { target: tab['target'] } : {}),
          // A run-code tab's `rollback` choice is dropped: the tab starts from its target's default level.
          ...(isLevel(tab['level']) ? { level: tab['level'] } : {}),
          ...(isSplit(tab['split']) ? { split: tab['split'] } : {}),
        },
      ];
    },
  );
  const activeId =
    isString(saved?.activeId) && tabs.some((t) => t.id === saved.activeId) ? saved.activeId : null;
  return { tabs, activeId: activeId ?? tabs[0]?.id ?? null };
}

function withoutLevel(tab: WorkbenchTab): WorkbenchTab {
  const copy = { ...tab };
  delete copy.level;
  return copy;
}

export const useWorkbenchTabsStore = defineStore('code.tabs', () => {
  const workspace = useWorkspaceStore();
  const scratchpads = useScratchpadsStore();
  const runs = useRunsStore();
  const tabs = shallowRef<WorkbenchTab[]>([]);
  const runTabs = shallowRef<RunViewTab[]>([]);
  const activeId = shallowRef<string | null>(null);
  /** A tab whose editor takes the focus once it shows (a new scratchpad is for typing in); cleared once taken. */
  const editorFocus = shallowRef<string | null>(null);
  /** The shown scratchpad's tab; null while a run view (or nothing) is shown. */
  const active = computed(() => tabs.value.find((tab) => tab.id === activeId.value) ?? null);
  const activeRun = computed(() => runTabs.value.find((tab) => tab.id === activeId.value) ?? null);
  /** The strip's tabs in order: the scratchpads, then the run views. */
  const strip = computed<readonly (WorkbenchTab | RunViewTab)[]>(() => [...tabs.value, ...runTabs.value]);

  const find = (id: string): WorkbenchTab | undefined => tabs.value.find((tab) => tab.id === id);
  const findRef = (ref: CodeScratchpadRef): WorkbenchTab | undefined =>
    tabs.value.find((tab) => refKey(tab.ref) === refKey(ref));

  /** Saves the shown scratchpad's pending text before something else takes its place. */
  async function flushActive(): Promise<void> {
    const shown = active.value;
    if (shown) await scratchpads.flush(shown.ref);
  }

  async function activate(id: string): Promise<void> {
    if (id === activeId.value || !strip.value.some((tab) => tab.id === id)) return;
    await flushActive();
    activeId.value = id;
  }

  /** Shows a stored run in its tab, opening one when needed; resolves the tab's id. */
  async function openRun(runId: string, title: string): Promise<string> {
    const existing = runTabs.value.find((tab) => tab.runId === runId);
    if (existing) {
      await activate(existing.id);
      return existing.id;
    }
    await flushActive();
    const tab: RunViewTab = { id: uuidv7(), runId, title };
    runTabs.value = [...runTabs.value, tab];
    activeId.value = tab.id;
    return tab.id;
  }

  /** Opens a scratchpad, or shows its tab when it is open already; resolves the tab's id. */
  async function open(
    ref: CodeScratchpadRef,
    options: { title?: string; target?: TargetChoice; level?: WorkbenchTab['level'] } = {},
  ): Promise<string> {
    const { title, ...state } = options;
    const existing = findRef(ref);
    if (existing) {
      if (Object.keys(state).length > 0) update(existing.id, state);
      await activate(existing.id);
      return existing.id;
    }
    await flushActive();
    await scratchpads.load(ref);
    const tab: WorkbenchTab = { id: uuidv7(), ref, title: title ?? scratchpads.title(ref), ...state };
    tabs.value = [...tabs.value, tab];
    activeId.value = tab.id;
    return tab.id;
  }

  function update(id: string, patch: Partial<Omit<WorkbenchTab, 'id'>>): void {
    tabs.value = tabs.value.map((tab) => (tab.id === id ? { ...tab, ...patch } : tab));
  }

  /** Removes a tab without saving anything (its scratchpad is gone, or it shows a stored run). */
  function drop(id: string): void {
    const index = strip.value.findIndex((tab) => tab.id === id);
    if (index < 0) return;
    runs.forget(id);
    tabs.value = tabs.value.filter((tab) => tab.id !== id);
    runTabs.value = runTabs.value.filter((tab) => tab.id !== id);
    if (activeId.value === id) activeId.value = (strip.value[index] ?? strip.value[index - 1])?.id ?? null;
  }

  /**
   * Closes a tab after saving its text. A shared scratchpad with edits nobody saved asks first; resolves false when
   * the tab stays open.
   */
  async function close(id: string): Promise<boolean> {
    if (runTabs.value.some((tab) => tab.id === id)) {
      drop(id);
      return true;
    }
    const tab = find(id);
    if (!tab) return false;
    if (tab.ref.source === 'shared' && scratchpads.dirty(tab.ref)) {
      const ctx = workbench();
      const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
      const discard = await ctx.dialogs.confirm({
        title: t('code.discard.title', { name: tab.title }),
        message: t('code.discard.message'),
        confirmLabel: t('code.discard.confirm'),
        destructive: true,
      });
      if (!discard) return false;
      scratchpads.discard(tab.ref);
    }
    await scratchpads.close(tab.ref);
    drop(id);
    return true;
  }

  /** Closes the tabs of a scratchpad that no longer exists. */
  function dropRef(ref: CodeScratchpadRef): void {
    const tab = findRef(ref);
    if (tab) drop(tab.id);
  }

  function save(): void {
    const part = workspace.applets['code'];
    const data: Saved = { tabs: plain(tabs.value), activeId: active.value?.id ?? null };
    workspace.applets = {
      ...workspace.applets,
      code: { layout: part?.layout ?? structuredClone(DEFAULT_LAYOUT), data },
    };
  }

  /**
   * A restored tab shows its scratchpad's newest run as before the relaunch, when its values were kept (hunt 7, call 5).
   * With no history to read, the tab keeps its prompt.
   */
  async function showLastRun(tab: WorkbenchTab): Promise<void> {
    const history = useHistoryStore();
    try {
      await history.refresh(tab.ref);
      const last = history.page(tab.ref).runs[0];
      if (!last?.valuesKept) return;
      useRunsStore().showStored(tab.id, storedRun(await history.get(last.runId), refKey(tab.ref)));
    } catch {
      // Nothing to show: the History panel says why when opened.
    }
  }

  /**
   * Restores the window's tabs (unless startup.restoreTabs is off), then saves them as they change. The saved data is
   * read from a plain copy: the workspace's own objects are reactive proxies, which a request can't carry over the port.
   */
  function listen(): () => void {
    const restored = useSettingsStore().get('startup.restoreTabs')
      ? parseSaved(plain(workspace.applets['code']?.data ?? null))
      : { tabs: [], activeId: null };
    tabs.value = restored.tabs;
    activeId.value = restored.activeId;
    for (const tab of restored.tabs) void showLastRun(tab);
    const offs = [
      watch([tabs, active], save),
      // A level choice holds for the target it was made for: once the tab runs elsewhere, it is forgotten, so coming
      // back starts from that target's default again.
      watch(
        () => tabs.value.map((tab) => targetKey(targetOf(tab))),
        (keys) => {
          if (tabs.value.some((tab, index) => tab.level && tab.level.for !== keys[index]))
            tabs.value = tabs.value.map((tab, index) =>
              tab.level && tab.level.for !== keys[index] ? withoutLevel(tab) : tab,
            );
        },
      ),
      // A rename shows in its tab. Only a changed title writes the tabs, so loading the list never saves the window.
      watch(
        () => scratchpads.list,
        () => {
          const renamed = (tab: WorkbenchTab): string | null => {
            const title = scratchpads.title(tab.ref);
            return title && title !== tab.title ? title : null;
          };
          if (tabs.value.some((tab) => renamed(tab) !== null))
            tabs.value = tabs.value.map((tab) => {
              const title = renamed(tab);
              return title === null ? tab : { ...tab, title };
            });
        },
      ),
    ];
    return () => {
      for (const off of offs) off();
    };
  }

  return {
    tabs,
    runTabs,
    strip,
    activeId,
    editorFocus,
    active,
    activeRun,
    find,
    activate,
    open,
    openRun,
    update,
    close,
    drop,
    dropRef,
    listen,
  };
});
