import {
  suiteError,
  toSuiteError,
  type CodeScratchpad,
  type CodeScratchpadRef,
  type CodeScratchpadDraft,
  type CodeScratchpadList,
  type CodeSharedScratchpad,
} from '@suite/contracts';
import { defineStore } from 'pinia';
import { computed, shallowReactive, shallowRef, watch } from 'vue';

import { inProjectScope, scopedProjectId, useProjectScope } from '#app/shared/composables/project-scope';
import { errorText } from '#app/shared/error-text';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { workbench } from '../composables/context';

// Run-code design §4: the scratchpads of the window's Project (with labs.projects on) and the global ones, the text
// each open scratchpad has in the editor, and saving it. A personal scratchpad saves itself 500 ms after the last
// edit; a shared one (a file in the Project folder) only when asked. Nothing that leaves a text behind loses it: a
// pending save is flushed first, and a failed save keeps the text.

/** One string per scratchpad, for maps and the run history. */
export const refKey = (ref: CodeScratchpadRef): string =>
  ref.source === 'personal' ? `personal:${ref.scratchpadId}` : `shared:${ref.projectId}/${ref.fileName}`;

export const personalRef = (scratchpadId: string): CodeScratchpadRef => ({
  source: 'personal',
  scratchpadId,
});

export const AUTOSAVE_MS = 500;

/** The editor's text of an open scratchpad; `dirty` until it is saved (a shared one, until Save). */
interface Buffer {
  code: string;
  dirty: boolean;
}

export const useScratchpadsStore = defineStore('code.scratchpads', () => {
  const workspace = useWorkspaceStore();
  const list = shallowRef<CodeScratchpadList>({ personal: [], shared: [] });
  const scope = useProjectScope();
  /** The window's Project, while the Projects UI is on. */
  const projectId = computed(() => scopedProjectId(scope.value));
  /**
   * The personal scratchpads the window lists (UI design pass principle 9, UI-19): its Project's, or under No project
   * those in no Project. The core lists a Project's and the global ones together.
   */
  const listed = computed(() =>
    list.value.personal.filter((pad) => inProjectScope(scope.value, [pad.projectId])),
  );
  const buffers = shallowReactive(new Map<string, Buffer>());
  const refs = new Map<string, CodeScratchpadRef>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const saving = new Map<string, Promise<void>>();
  let request = 0;

  async function refresh(): Promise<void> {
    const mine = ++request;
    const project = projectId.value;
    const result = await workbench().core.code.scratchpads.list(
      project === null ? {} : { projectId: project },
    );
    if (mine === request) list.value = result;
  }

  /** A refresh nobody asked for (focus, a Project change): a failure leaves the list as it was. */
  const refreshQuietly = (): Promise<void> => refresh().catch(() => undefined);

  const text = (ref: CodeScratchpadRef): string | undefined => buffers.get(refKey(ref))?.code;
  const dirty = (ref: CodeScratchpadRef): boolean => buffers.get(refKey(ref))?.dirty ?? false;

  const personal = (id: string): CodeScratchpad | undefined =>
    list.value.personal.find((pad) => pad.id === id);

  /** Names of personal scratchpads loaded from outside the list (another Project's, opened by a hand-off). */
  const names = new Map<string, string>();

  /** What a tab calls the scratchpad: its name, or a shared file's file name; '' while unknown. */
  const title = (ref: CodeScratchpadRef): string =>
    ref.source === 'shared'
      ? ref.fileName
      : (personal(ref.scratchpadId)?.name ?? names.get(ref.scratchpadId) ?? '');

  /** Drops an open scratchpad's unsaved text (a shared file's edits the user chose to discard). */
  function discard(ref: CodeScratchpadRef): void {
    const key = refKey(ref);
    clearTimeout(timers.get(key));
    timers.delete(key);
    buffers.delete(key);
    refs.delete(key);
  }

  /** A shared file, from the list or, for a Project other than the window's, from the core. */
  async function sharedFile(
    ref: Extract<CodeScratchpadRef, { source: 'shared' }>,
  ): Promise<CodeSharedScratchpad> {
    const match = (pad: CodeSharedScratchpad): boolean =>
      pad.projectId === ref.projectId && pad.fileName === ref.fileName;
    const found =
      list.value.shared.find(match) ??
      (await workbench().core.code.scratchpads.list({ projectId: ref.projectId })).shared.find(match);
    if (!found) throw suiteError('NOT_FOUND', `${ref.fileName} is no longer in the Project folder`);
    return found;
  }

  /** The scratchpad's text: the editor's if it is open, else from the core. */
  async function load(ref: CodeScratchpadRef): Promise<string> {
    const key = refKey(ref);
    refs.set(key, ref);
    const open = buffers.get(key);
    if (open) return open.code;
    let code: string;
    if (ref.source === 'personal') {
      const pad = await workbench().core.code.scratchpads.get({ id: ref.scratchpadId });
      names.set(pad.id, pad.name);
      code = pad.code;
    } else code = (await sharedFile(ref)).code;
    // An edit may have arrived meanwhile: it wins.
    if (!buffers.has(key)) buffers.set(key, { code, dirty: false });
    return buffers.get(key)?.code ?? code;
  }

  function editCode(ref: CodeScratchpadRef, code: string): void {
    const key = refKey(ref);
    refs.set(key, ref);
    buffers.set(key, { code, dirty: true });
    if (ref.source !== 'personal') return;
    clearTimeout(timers.get(key));
    timers.set(
      key,
      setTimeout(() => void save(ref).catch(() => undefined), AUTOSAVE_MS),
    );
  }

  /**
   * Saves a personal scratchpad's pending text now; one save at a time per scratchpad. The feature context is taken
   * before anything waits, so a save started while the feature shuts down still reaches the core.
   */
  async function save(ref: Extract<CodeScratchpadRef, { source: 'personal' }>): Promise<void> {
    const ctx = workbench();
    const key = refKey(ref);
    clearTimeout(timers.get(key));
    timers.delete(key);
    // Without a save in flight this runs on synchronously, so the request leaves before a shutdown closes the core.
    const inFlight = saving.get(key);
    if (inFlight) await inFlight;
    const buffer = buffers.get(key);
    if (!buffer?.dirty) return;
    const work = ctx.core.code.scratchpads
      .update({ id: ref.scratchpadId, patch: { code: buffer.code } })
      .then((saved) => {
        if (buffers.get(key)?.code === buffer.code) buffers.set(key, { code: buffer.code, dirty: false });
        list.value = {
          ...list.value,
          personal: list.value.personal.map((pad) => (pad.id === saved.id ? saved : pad)),
        };
      })
      .catch((error: unknown) => {
        ctx.toasts.show({
          kind: 'error',
          title: ctx.i18n.t('code.toast.saveFailed'),
          description: errorText(toSuiteError(error), ctx.i18n),
        });
      });
    saving.set(key, work);
    await work;
    if (saving.get(key) === work) saving.delete(key);
  }

  /** Saves pending edits now: of one scratchpad, or of every open one. Shared scratchpads wait for Save. */
  async function flush(ref?: CodeScratchpadRef): Promise<void> {
    const targets = ref ? [ref] : [...refs.values()];
    await Promise.all(
      targets.map((target) =>
        target.source === 'personal' && (timers.has(refKey(target)) || dirty(target))
          ? save(target)
          : (saving.get(refKey(target)) ?? Promise.resolve()),
      ),
    );
  }

  /** Forgets an open scratchpad's text after its pending save (its tab closed). */
  async function close(ref: CodeScratchpadRef): Promise<void> {
    await flush(ref);
    const key = refKey(ref);
    if (!dirty(ref)) {
      buffers.delete(key);
      refs.delete(key);
    }
  }

  /** "Scratchpad N": the first number no listed scratchpad uses. */
  function nextName(): string {
    const taken = new Set(list.value.personal.map((pad) => pad.name));
    const { i18n } = workbench();
    for (let n = 1; ; n++) {
      const name = i18n.t('code.scratchpad.defaultName', { n });
      if (!taken.has(name)) return name;
    }
  }

  /** A new personal scratchpad; by default named "Scratchpad N" in the window's Project and environment. */
  async function create(draft: Partial<CodeScratchpadDraft> = {}): Promise<CodeScratchpad> {
    const project = draft.projectId !== undefined ? draft.projectId : projectId.value;
    const environmentKey =
      draft.environmentKey !== undefined
        ? draft.environmentKey
        : project !== null && project === projectId.value
          ? (workspace.activeProject?.environmentKey ?? null)
          : null;
    const created = await workbench().core.code.scratchpads.create({
      draft: { name: draft.name ?? nextName(), code: draft.code ?? '', projectId: project, environmentKey },
    });
    buffers.set(refKey(personalRef(created.id)), { code: created.code, dirty: false });
    await refreshQuietly();
    return created;
  }

  async function rename(id: string, name: string): Promise<void> {
    await workbench().core.code.scratchpads.update({ id, patch: { name } });
    await refreshQuietly();
  }

  async function remove(id: string): Promise<void> {
    const key = refKey(personalRef(id));
    clearTimeout(timers.get(key));
    timers.delete(key);
    await workbench().core.code.scratchpads.remove({ id });
    buffers.delete(key);
    refs.delete(key);
    await refreshQuietly();
  }

  /** Writes the scratchpad into the Project folder; asks before replacing a file that is already there. */
  async function saveToRepository(id: string): Promise<void> {
    const ctx = workbench();
    const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
    await flush(personalRef(id));
    let result = await ctx.core.code.scratchpads.saveToRepository({ id, overwrite: false });
    if (result.status === 'exists') {
      const overwrite = await ctx.dialogs.confirm({
        title: t('code.saveToRepository.existsTitle'),
        message: t('code.saveToRepository.exists', { path: result.path }),
        confirmLabel: t('code.saveToRepository.overwrite'),
        destructive: true,
      });
      if (!overwrite) return;
      result = await ctx.core.code.scratchpads.saveToRepository({ id, overwrite: true });
    }
    ctx.toasts.show({ kind: 'success', title: t('code.toast.savedToRepository'), description: result.path });
    await refreshQuietly();
  }

  /** Save of an edited shared scratchpad: writes its file. */
  async function saveShared(ref: Extract<CodeScratchpadRef, { source: 'shared' }>): Promise<void> {
    const key = refKey(ref);
    const code = buffers.get(key)?.code ?? (await load(ref));
    await workbench().core.code.scratchpads.writeShared({
      projectId: ref.projectId,
      fileName: ref.fileName,
      code,
    });
    if (buffers.get(key)?.code === code) buffers.set(key, { code, dirty: false });
    await refreshQuietly();
  }

  /** Save as personal copy: a scratchpad of the file's Project with the edited text; the file keeps its own. */
  async function saveAsPersonalCopy(
    ref: Extract<CodeScratchpadRef, { source: 'shared' }>,
  ): Promise<CodeScratchpad> {
    const key = refKey(ref);
    const file = await sharedFile(ref);
    const copy = await create({
      name: file.name,
      code: buffers.get(key)?.code ?? file.code,
      projectId: ref.projectId,
    });
    buffers.delete(key);
    refs.delete(key);
    return copy;
  }

  /**
   * Keeps the list current: now, when the window's Project changes, when the window gets the focus back and when the
   * Project changes elsewhere; flushes pending saves when the window leaves the applet. Returns the function that
   * stops.
   */
  function listen(ctx: FeatureContext): () => void {
    void refreshQuietly();
    const onFocus = (): void => void refreshQuietly();
    // The window going away (reload, close) saves what the debounce still holds.
    const onPageHide = (): void => void flush().catch(() => undefined);
    window.addEventListener('focus', onFocus);
    window.addEventListener('pagehide', onPageHide);
    const offs = [
      watch(projectId, () => void refreshQuietly()),
      watch(
        () => workspace.activeApplet,
        (applet, previous) => {
          if (previous === 'code' && applet !== 'code') void flush();
        },
      ),
      ctx.core.on('projects.changed', ({ projectId: changed }) => {
        if (changed === projectId.value) void refreshQuietly();
      }),
      () => window.removeEventListener('focus', onFocus),
      () => window.removeEventListener('pagehide', onPageHide),
    ];
    return () => {
      for (const off of offs) off();
      // Shutting down: the core is closing too, so nothing more can be sent (pagehide already saved); leave no timer.
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }

  return {
    list,
    listed,
    projectId,
    refresh,
    personal,
    title,
    discard,
    load,
    text,
    dirty,
    editCode,
    flush,
    close,
    create,
    rename,
    remove,
    saveToRepository,
    saveShared,
    saveAsPersonalCopy,
    listen,
  };
});
