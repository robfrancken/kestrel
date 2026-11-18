import type { SystemChange, SystemChangeKind, SystemPreview } from '@suite/contracts';
import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { manager, tryCore } from '../composables/context';
import { rowAction, undoOrder } from '../composables/system';

// System integration (local sites Phase 3 plan §3.2): the three changes, kept current by sites.system.changed, and the
// preview dialog. Nothing changes without its preview: Turn on and Undo show the exact files, contents and commands,
// and Confirm sends each preview's hash, so the core refuses a plan that changed since (PREVIEW_REQUIRED), and the new
// plan is shown instead. The provision rung and the OS's own prompt come after. Where {brand} can't ask for admin the
// preview is the script to run by hand, and Check records the change that script made. The ports toggle (macOS,
// Windows) runs its preview once confirmed, and only while that preview has no step at all. The list reads no problem back, so
// the problem a Turn on, Undo or Check met stays on its row while the row is as that left it: a Turn on that stopped
// part way reads "on, with a problem", with Undo (security review of #348, B3).

export interface SystemDialog {
  previews: SystemPreview[];
  /** Confirm runs the previews that aren't manual (Turn on, Undo, Undo everything); false: Preview, a look only. */
  act: boolean;
  /** The core's plan changed since the user saw it: these are the plans as they are now. */
  changed: boolean;
}

type Asked = { kind: SystemChangeKind; undo: boolean };

export const useSystemStore = defineStore('sites.manager.system', () => {
  const open = shallowRef(false);
  const changes = shallowRef<SystemChange[]>([]);
  const loaded = shallowRef(false);
  const dialog = shallowRef<SystemDialog | null>(null);
  const busy = shallowRef(false);
  /** Each manual script shown, by kind: the hash of the preview Check records. */
  const pending = shallowRef<ReadonlyMap<SystemChangeKind, string>>(new Map());

  /** The problem each kind's last Turn on, Undo or Check met, with the state it left the row in. */
  const met = new Map<SystemChangeKind, Pick<SystemChange, 'state' | 'problem'>>();

  const changeOf = (kind: SystemChangeKind) => changes.value.find((change) => change.kind === kind);

  function note(change: SystemChange): void {
    if (change.problem === null) met.delete(change.kind);
    else met.set(change.kind, { state: change.state, problem: change.problem });
  }

  /** A listed change with the problem last met on it, while its state is still the one that left. */
  function withProblem(change: SystemChange): SystemChange {
    const last = met.get(change.kind);
    if (last === undefined || change.problem !== null) return change;
    if (last.state !== change.state) {
      met.delete(change.kind);
      return change;
    }
    return { ...change, problem: last.problem };
  }

  async function load(): Promise<void> {
    const found = await tryCore('sites.system.error.list', () => manager().core.sites.system.list({}));
    if (found === undefined) return;
    changes.value = found.map(withProblem);
    loaded.value = true;
  }

  function show(): void {
    open.value = true;
    void load();
  }

  const previewOf = (kind: SystemChangeKind, undo: boolean) =>
    tryCore('sites.system.error.preview', () =>
      manager().core.sites.system.preview(undo ? { kind, undo: true } : { kind }),
    );

  async function previewsOf(asked: readonly Asked[]): Promise<SystemPreview[] | undefined> {
    const previews: SystemPreview[] = [];
    for (const { kind, undo } of asked) {
      const preview = await previewOf(kind, undo);
      if (preview === undefined) return undefined;
      previews.push(preview);
    }
    return previews;
  }

  function remember(previews: readonly SystemPreview[]): void {
    const next = new Map(pending.value);
    for (const preview of previews) if (preview.manual) next.set(preview.kind, preview.previewHash);
    pending.value = next;
  }

  async function showDialog(asked: readonly Asked[], act: boolean): Promise<void> {
    const previews = await previewsOf(asked);
    if (previews === undefined) return;
    if (act) remember(previews);
    dialog.value = { previews, act, changed: false };
  }

  /** Preview: what the row's next step would change, without doing it. */
  function look(kind: SystemChangeKind): Promise<void> {
    const change = changeOf(kind);
    return showDialog([{ kind, undo: change !== undefined && rowAction(change) === 'undo' }], false);
  }

  /** Turn on, or Undo: the preview first; Confirm runs it. */
  const ask = (kind: SystemChangeKind, undo: boolean): Promise<void> => showDialog([{ kind, undo }], true);

  /** Undo everything: every change that is on, in reverse order, in one dialog. */
  const askUndoAll = (): Promise<void> =>
    showDialog(
      undoOrder(changes.value).map((kind) => ({ kind, undo: true })),
      true,
    );

  /** One preview's change, by its hash; 'changed' when the core's plan is no longer the one shown. */
  async function run(preview: SystemPreview): Promise<'done' | 'changed' | 'stopped'> {
    const { core } = manager();
    const params = { kind: preview.kind, previewHash: preview.previewHash };
    let changed = false;
    const done = await tryCore(
      preview.undo ? 'sites.system.error.undo' : 'sites.system.error.apply',
      () => (preview.undo ? core.sites.system.undo(params) : core.sites.system.apply(params)),
      (error) => {
        changed = error.code === 'PREVIEW_REQUIRED';
        return changed;
      },
    );
    if (done !== undefined) note(done);
    return changed ? 'changed' : done === undefined ? 'stopped' : 'done';
  }

  /**
   * Runs the dialog's previews in order. A manual one stays, for its script and Check. A plan that changed is shown
   * again with what follows it; a refusal or a declined prompt stops, and the dialog keeps what is left.
   */
  async function confirm(): Promise<void> {
    const shown = dialog.value;
    if (!shown?.act || busy.value) return;
    busy.value = true;
    try {
      const kept: SystemPreview[] = [];
      for (const [index, preview] of shown.previews.entries()) {
        if (preview.manual) {
          kept.push(preview);
          continue;
        }
        const outcome = await run(preview);
        if (outcome === 'done') continue;
        const rest = shown.previews.slice(index);
        if (outcome === 'stopped') {
          dialog.value = { ...shown, previews: [...kept, ...rest] };
          return;
        }
        const fresh = await previewsOf(rest.map(({ kind, undo }) => ({ kind, undo })));
        if (fresh !== undefined) {
          remember(fresh);
          dialog.value = { previews: [...kept, ...fresh], act: true, changed: true };
        }
        return;
      }
      dialog.value = kept.length > 0 ? { previews: kept, act: true, changed: false } : null;
    } finally {
      busy.value = false;
      void load();
    }
  }

  /** After the manual script: records the change that the script shown made. */
  async function check(kind: SystemChangeKind): Promise<void> {
    const previewHash = pending.value.get(kind);
    if (previewHash === undefined || busy.value) return;
    busy.value = true;
    const checked = await tryCore('sites.system.error.check', () =>
      manager().core.sites.system.check({ kind, previewHash }),
    );
    busy.value = false;
    if (checked === undefined) return;
    note(checked);
    const next = new Map(pending.value);
    next.delete(kind);
    pending.value = next;
    await load();
  }

  /**
   * The ports toggle (§3.2.4): from its preview, once confirmed, while that changes nothing on the system; else the
   * dialog.
   */
  async function toggle(kind: SystemChangeKind): Promise<void> {
    const change = changeOf(kind);
    if (change === undefined || busy.value) return;
    // Busy before the first await: a second press while the preview loads or the confirm is open does nothing.
    busy.value = true;
    try {
      const preview = await previewOf(kind, change.state !== 'off');
      if (preview === undefined) return;
      if (preview.steps.length > 0 || preview.manual) {
        remember([preview]);
        dialog.value = { previews: [preview], act: true, changed: false };
        return;
      }
      // No step to show, but every site's address changes (UI clarity audit item 44): it still asks first.
      const { dialogs, i18n } = manager();
      const to = preview.undo ? 'off' : 'on';
      const confirmed = await dialogs.confirm({
        title: i18n.t(`sites.system.ports.confirmTitle.${to}`),
        message: i18n.t(`sites.system.ports.confirmMessage.${to}`),
        confirmLabel: i18n.t(`sites.system.ports.confirm.${to}`),
      });
      if (!confirmed) return;
      await run(preview);
    } finally {
      busy.value = false;
    }
    await load();
  }

  function close(): void {
    dialog.value = null;
  }

  function listen(ctx: FeatureContext): () => void {
    return ctx.core.on('sites.system.changed', () => {
      if (loaded.value) void load();
    });
  }

  return {
    open,
    changes,
    loaded,
    dialog,
    busy,
    pending,
    load,
    show,
    look,
    ask,
    askUndoAll,
    confirm,
    check,
    toggle,
    close,
    listen,
  };
});
