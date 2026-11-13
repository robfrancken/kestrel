import {
  isSuiteError,
  type SqlFileEncoding,
  type SqlFileEol,
  type SqlFileExpect,
  type SqlFileStat,
  type SqlFileWriteResult,
} from '@suite/contracts';
import type { CoreClient } from '@suite/rpc';
import { computed, effectScope, shallowRef, watch, type ComputedRef, type ShallowRef } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { fileName } from './paths';
import { restoreFile, type FileBanner } from './restore';
import { textHash } from './text-hash';

// A query tab's file backing (database 1.x §6.1, §6.3): what the tab last read or wrote, whether its text differs, the
// banners when the disk disagrees, and saves that never replace a version the tab didn't read without the user
// choosing to. The tab's draft keeps the text itself, so unsaved changes survive a quit or a crash (E11).

/** In the query tab's payload (its own, not a contract). */
export interface QueryFile {
  /** Absolute, as sqlFiles.read returned it (a symlink's own path). */
  path: string;
  /** The disk version the tab last read or wrote: the next save writes only over it. */
  diskHash: string;
  /** textHash of the text at that moment: tells unsaved changes from a draft after a restart. */
  baseline: string;
  encoding: SqlFileEncoding;
  eol: SqlFileEol;
  /** Kept current, so the tab type's restoreAlways can decide before drafts load. */
  modified: boolean;
}

export type { FileBanner };
/** Why a read or a save failed (the banners readFailed and saveFailed), with the file it was about. */
export interface FileFailure {
  name: string;
  reason: string;
}
export type SaveOutcome = 'saved' | 'conflict' | 'failed';

/** A version of the file and the text it holds: after a read, or after a write of that text. */
export interface FileVersion {
  path: string;
  text: string;
  hash: string;
  encoding: SqlFileEncoding;
  eol: SqlFileEol;
}

export interface FileBackingDeps {
  ctx: Pick<FeatureContext, 'core' | 'toasts' | 'i18n'>;
  text: ShallowRef<string>;
  /** Replaces the tab's text; through the editor, one undoable step (Mod+Z brings the old text back). */
  setText(text: string): void;
  file(): QueryFile | undefined;
  setFile(file: QueryFile): void;
  /** A file was opened or saved: recent files and the last folder. */
  remember(path: string): void;
}

export interface FileBacking {
  /** Reactive. Whether the text differs from the disk's (always, while the file is gone). */
  readonly modified: ComputedRef<boolean>;
  readonly banner: ShallowRef<FileBanner>;
  /** Reactive. The failure the readFailed or saveFailed banner names; null under any other banner. */
  readonly failure: ShallowRef<FileFailure | null>;
  current(): QueryFile | null;
  /** The tab opened with the file's text (`query.openFile`): that text is the disk's. */
  opened(text: string): void;
  /** Backs the tab with this version (after a read or a Save as), without touching the text. */
  attach(version: FileVersion): void;
  /** A restart: the draft (null when there is none) against the disk, by the restore table. */
  restore(draft: string | null): Promise<void>;
  /** An outside-change check's answer for this file. */
  check(stat: SqlFileStat): Promise<void>;
  /** Writes the text over the version the tab read; `overwrite` replaces whatever is there. */
  save(options?: { overwrite?: boolean }): Promise<SaveOutcome>;
  /** Save as file: writes the text to `target`, which then backs the tab. 'exists' when `expect: 'new'` met a file. */
  saveAs(
    target: Pick<QueryFile, 'path' | 'encoding' | 'eol'>,
    expect: 'new' | 'any',
  ): Promise<'saved' | 'exists' | 'failed'>;
  /** Reads the disk's version into the tab (one undoable step). False when it can't be read. */
  reload(): Promise<boolean>;
  /** "Keep my version": the next save replaces the disk's. */
  keepMine(): void;
  /** Hides the banner (Cancel). */
  dismiss(): void;
  dispose(): void;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/** The 1-based line of the first lone surrogate, which the core writes as U+FFFD (§6.5); null when there is none. */
export function loneSurrogateLine(text: string): number | null {
  const match = new RegExp(LONE_SURROGATE.source).exec(text);
  return match === null ? null : text.slice(0, match.index).split('\n').length;
}

const errorMessage = (error: unknown): string =>
  isSuiteError(error) || error instanceof Error ? error.message : String(error);

/** A read that finds no file to back the tab: gone, or no longer a readable text file (§6.5: same banner). */
const isGone = (error: unknown): boolean =>
  isSuiteError(error) && (error.code === 'NOT_FOUND' || error.code === 'INVALID_INPUT');

export function createFileBacking(deps: FileBackingDeps): FileBacking {
  const { ctx, text } = deps;
  const core: Pick<CoreClient, 'sqlFiles'> = ctx.core;
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const scope = effectScope(true);
  /** The disk's text as the tab last knew it; modified compares against it. */
  const base = shallowRef<string | null>(null);
  /** Whether the file was found gone (or not a file) since. */
  const missing = shallowRef(false);
  /** False until the tab's text and the disk have been compared (open, restore). */
  const known = shallowRef(false);
  const banner = shallowRef<FileBanner>(null);
  const failure = shallowRef<FileFailure | null>(null);
  /** "Keep my version" or Overwrite: the next save replaces whatever is there. */
  let overwrite = false;
  /** The latest outside version seen, and the one the user chose to keep their text over. */
  let seenHash: string | null = null;
  let keptOver: string | null = null;
  /** A save in flight: a check meanwhile would see the new version before the tab has it. */
  let saving = false;

  const current = (): QueryFile | null => deps.file() ?? null;
  const name = (): string => fileName(current()?.path ?? '');

  function showBanner(value: FileBanner, failed: FileFailure | null = null): void {
    banner.value = value;
    failure.value = failed;
  }
  /** A read or a save that failed leaves the tab's text as it is and needs a decision: the tab's banner says why. */
  const failed = (value: 'readFailed' | 'saveFailed', name: string, error: unknown): void =>
    showBanner(value, { name, reason: errorMessage(error) });

  const modified = computed(() => {
    const file = deps.file();
    if (!file) return false;
    if (!known.value) return file.modified;
    return missing.value || base.value === null || text.value !== base.value;
  });

  scope.run(() =>
    // The payload follows, so restoreAlways sees it before the next start.
    watch(modified, (value) => {
      const file = deps.file();
      if (known.value && file && file.modified !== value) deps.setFile({ ...file, modified: value });
    }),
  );

  function settle(text: string, banners: FileBanner = null): void {
    base.value = text;
    missing.value = false;
    known.value = true;
    showBanner(banners);
    overwrite = false;
    keptOver = null;
  }

  function attach(version: FileVersion): void {
    deps.setFile({
      path: version.path,
      diskHash: version.hash,
      baseline: textHash(version.text),
      encoding: version.encoding,
      eol: version.eol,
      modified: version.text !== text.value,
    });
    seenHash = version.hash;
    settle(version.text);
  }

  function goneFound(): void {
    missing.value = true;
    known.value = true;
    showBanner('deleted');
  }

  async function reload(): Promise<boolean> {
    const file = current();
    if (!file) return false;
    try {
      const read = await core.sqlFiles.read({ path: file.path });
      deps.setText(read.text);
      attach(read);
      return true;
    } catch (error) {
      if (isGone(error)) goneFound();
      else failed('readFailed', name(), error);
      return false;
    }
  }

  /**
   * Writes the text to `target` with `expect`. Written: the tab is backed by that file, clean, with the text the core
   * wrote (lone surrogates became U+FFFD: a warning names the line). Otherwise what the core found there.
   */
  async function write(
    target: Pick<QueryFile, 'path' | 'encoding' | 'eol'>,
    expect: SqlFileExpect,
  ): Promise<'saved' | 'failed' | Exclude<SqlFileWriteResult, { status: 'written' }>> {
    const written = text.value;
    let result: SqlFileWriteResult;
    saving = true;
    try {
      result = await core.sqlFiles.write({ ...target, text: written, expect });
    } catch (error) {
      failed('saveFailed', fileName(target.path), error);
      return 'failed';
    } finally {
      saving = false;
    }
    if (result.status !== 'written') return result;
    const line = loneSurrogateLine(written);
    const saved = line === null ? written : written.replace(LONE_SURROGATE, '\uFFFD');
    if (line !== null) {
      if (text.value === written) deps.setText(saved);
      ctx.toasts.show({
        kind: 'warning',
        title: t('query.file.toast.replaced', { name: fileName(target.path), line }),
      });
    }
    attach({ ...target, text: saved, hash: result.hash });
    deps.remember(target.path);
    return 'saved';
  }

  return {
    modified,
    banner,
    failure,
    current,
    opened: (value) => settle(value),
    attach,
    async restore(draft) {
      const file = current();
      if (!file) return;
      const disk = await core.sqlFiles.read({ path: file.path }).catch((error: unknown) => {
        if (!isGone(error)) throw error;
        return null;
      });
      if (draft === null) {
        // No draft to restore (it was lost): the disk is the text.
        if (disk === null) goneFound();
        else {
          deps.setText(disk.text);
          attach(disk);
        }
        return;
      }
      const restored = restoreFile({ file, draft, disk });
      if (restored.text !== text.value) deps.setText(restored.text);
      if (disk !== null && restored.refresh) attach(disk);
      else if (disk === null) goneFound();
      else {
        seenHash = disk.hash;
        settle(disk.text, restored.banner);
      }
      if (restored.toast === 'reloaded')
        ctx.toasts.show({
          kind: 'info',
          title: t('query.file.toast.reloaded', { name: name() }),
          reason: t('query.file.toast.reloadedHint'),
        });
    },
    async check(stat) {
      const file = current();
      if (!file || !known.value || saving) return;
      if (!stat.exists) {
        if (!missing.value) goneFound();
        return;
      }
      seenHash = stat.hash;
      if (stat.hash === file.diskHash) {
        if (missing.value) {
          missing.value = false;
          if (banner.value === 'deleted') showBanner(null);
        }
        return;
      }
      if (stat.hash === keptOver) return;
      if (!modified.value) {
        if (await reload())
          ctx.toasts.show({
            kind: 'info',
            title: t('query.file.toast.reloaded', { name: name() }),
            reason: t('query.file.toast.reloadedHint'),
          });
        return;
      }
      missing.value = false;
      if (banner.value !== 'saveConflict') showBanner('changedOnDisk');
    },
    async save(options = {}) {
      const file = current();
      if (!file) return 'failed';
      const expect: SqlFileExpect =
        options.overwrite || overwrite ? 'any' : missing.value ? 'new' : { hash: file.diskHash };
      const result = await write(file, expect);
      if (result === 'failed' || result === 'saved') return result;
      seenHash = result.current?.hash ?? null;
      if (result.current === null) goneFound();
      else showBanner('saveConflict');
      return 'conflict';
    },
    async saveAs(target, expect) {
      const result = await write(target, expect);
      return typeof result === 'string' ? result : 'exists';
    },
    reload,
    keepMine() {
      overwrite = true;
      keptOver = seenHash;
      showBanner(null);
    },
    dismiss() {
      showBanner(null);
    },
    dispose: () => scope.stop(),
  };
}
