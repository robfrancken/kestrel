import { createMockCoreClient } from '@suite/mock-core/testing';
import type { CoreClient } from '@suite/rpc';
import { shallowRef } from 'vue';
import { describe, expect, it, vi } from 'vitest';

import { createFileBacking, loneSurrogateLine, type QueryFile } from '../backing';
import { textHash } from '../text-hash';

// Database 1.x §6.1, §6.3: a file tab's backing on the mock core's files.

const PATH = '/q/orders.sql';

async function setup(text = 'select 1;\n') {
  const client = createMockCoreClient({ scenario: 'empty' });
  // The client is a proxy: spy through a plain object.
  const write = vi.fn((params: Parameters<CoreClient['sqlFiles']['write']>[0]) =>
    client.sqlFiles.write(params),
  );
  const core = {
    sqlFiles: {
      read: (params: { path: string }) => client.sqlFiles.read(params),
      write,
      stat: (params: { paths: string[] }) => client.sqlFiles.stat(params),
    },
  } as unknown as CoreClient;
  await core.sqlFiles.write({ path: PATH, text, encoding: 'utf8', eol: 'lf', expect: 'new' });
  const read = await core.sqlFiles.read({ path: PATH });
  const toasts: { kind: string; title: string }[] = [];
  const remembered: string[] = [];
  const tabText = shallowRef(read.text);
  const file = shallowRef<QueryFile | undefined>(undefined);
  const backing = createFileBacking({
    ctx: {
      core,
      toasts: { show: (toast) => void toasts.push(toast) },
      i18n: { t: (key, params) => (params ? `${key} ${JSON.stringify(params)}` : key) },
    },
    text: tabText,
    setText: (value) => void (tabText.value = value),
    file: () => file.value,
    setFile: (value) => void (file.value = value),
    remember: (path) => void remembered.push(path),
  });
  backing.attach(read);
  /** Writes the file "outside" the app. */
  const outside = async (value: string) => {
    write.mockClear();
    await core.sqlFiles.write({ path: PATH, text: value, encoding: 'utf8', eol: 'lf', expect: 'any' });
    write.mockClear();
  };
  const stat = async () => (await core.sqlFiles.stat({ paths: [PATH] }))[0]!;
  return { core, backing, tabText, file, toasts, remembered, write, outside, stat, read };
}

describe('file backing', () => {
  it('is clean after attach, modified after an edit, and keeps the payload current', async () => {
    const { backing, tabText, file, read } = await setup();
    expect(file.value).toEqual({
      path: PATH,
      diskHash: read.hash,
      baseline: textHash(read.text),
      encoding: 'utf8',
      eol: 'lf',
      modified: false,
    });
    expect(backing.modified.value).toBe(false);
    tabText.value = 'select 2;\n';
    expect(backing.modified.value).toBe(true);
    await Promise.resolve();
    expect(file.value?.modified).toBe(true);
  });

  it('saves over the version it read, and is clean again', async () => {
    const { backing, tabText, write, remembered, core, read } = await setup();
    tabText.value = 'select 2;\n';
    expect(await backing.save()).toBe('saved');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ expect: { hash: read.hash } }));
    expect(backing.modified.value).toBe(false);
    expect((await core.sqlFiles.read({ path: PATH })).text).toBe('select 2;\n');
    expect(remembered).toEqual([PATH]);
  });

  it('reloads a clean tab when the file changed outside, with a toast', async () => {
    const { backing, tabText, outside, stat, toasts } = await setup();
    await outside('theirs\n');
    await backing.check(await stat());
    expect(tabText.value).toBe('theirs\n');
    expect(backing.modified.value).toBe(false);
    expect(backing.banner.value).toBeNull();
    expect(toasts.map((toast) => toast.title)).toEqual([
      expect.stringContaining('query.file.toast.reloaded'),
    ]);
  });

  it('never reloads a modified tab: the "changed on disk" banner asks', async () => {
    const { backing, tabText, outside, stat } = await setup();
    tabText.value = 'mine\n';
    await outside('theirs\n');
    await backing.check(await stat());
    expect(tabText.value).toBe('mine\n');
    expect(backing.banner.value).toBe('changedOnDisk');
    expect(await backing.reload()).toBe(true);
    expect(tabText.value).toBe('theirs\n');
    expect(backing.modified.value).toBe(false);
  });

  it('Keep my version: the banner goes, stays gone for that version, and the next save sends any', async () => {
    const { backing, tabText, outside, stat, write, core } = await setup();
    tabText.value = 'mine\n';
    await outside('theirs\n');
    await backing.check(await stat());
    backing.keepMine();
    expect(backing.banner.value).toBeNull();
    await backing.check(await stat());
    expect(backing.banner.value).toBeNull();
    expect(await backing.save()).toBe('saved');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ expect: 'any' }));
    expect((await core.sqlFiles.read({ path: PATH })).text).toBe('mine\n');
  });

  it('a save over a newer disk version writes nothing and shows the conflict; Overwrite replaces it', async () => {
    const { backing, tabText, outside, core } = await setup();
    tabText.value = 'mine\n';
    await outside('theirs\n');
    expect(await backing.save()).toBe('conflict');
    expect(backing.banner.value).toBe('saveConflict');
    expect((await core.sqlFiles.read({ path: PATH })).text).toBe('theirs\n');
    expect(backing.modified.value).toBe(true);
    expect(await backing.save({ overwrite: true })).toBe('saved');
    expect((await core.sqlFiles.read({ path: PATH })).text).toBe('mine\n');
    expect(backing.banner.value).toBeNull();
  });

  it('a gone file shows "no longer on disk", is modified, and Save only creates a file (expect new)', async () => {
    const { backing, write, core } = await setup();
    // The mock's files are deleted by editing its store; a stat that says so is the same to the backing.
    await backing.check({ path: PATH, exists: false });
    expect(backing.banner.value).toBe('deleted');
    expect(backing.modified.value).toBe(true);
    await core.sqlFiles.write({
      path: '/q/other.sql',
      text: 'x',
      encoding: 'utf8',
      eol: 'lf',
      expect: 'new',
    });
    write.mockClear();
    // The file is still in the mock, so 'new' meets it: the conflict banner offers Overwrite.
    expect(await backing.save()).toBe('conflict');
    expect(write).toHaveBeenCalledWith(expect.objectContaining({ expect: 'new' }));
    expect(backing.banner.value).toBe('saveConflict');
  });

  it('writes lone surrogates as U+FFFD, says on which line, and shows the saved text', async () => {
    const { backing, tabText, toasts } = await setup();
    tabText.value = 'select 1;\nselect \uD800;\n';
    expect(await backing.save()).toBe('saved');
    expect(tabText.value).toBe('select 1;\nselect �;\n');
    expect(backing.modified.value).toBe(false);
    expect(toasts.map((toast) => toast.kind)).toEqual(['warning']);
    expect(toasts[0]?.title).toContain('"line":2');
    expect(loneSurrogateLine('a\nb\uDC00')).toBe(2);
    expect(loneSurrogateLine('🙂')).toBeNull();
  });

  it('a failed save keeps the text modified and says why', async () => {
    const { backing, tabText, write, toasts } = await setup();
    tabText.value = 'mine\n';
    write.mockRejectedValueOnce(
      Object.assign(new Error('orders.sql could not be written (EACCES)'), {
        code: 'IO_ERROR',
        retryable: false,
      }),
    );
    expect(await backing.save()).toBe('failed');
    expect(backing.modified.value).toBe(true);
    // A decision to make (try again, or save elsewhere): the tab's banner, not a toast (UI-14).
    expect(toasts).toEqual([]);
    expect(backing.banner.value).toBe('saveFailed');
    expect(backing.failure.value).toEqual({
      name: 'orders.sql',
      reason: 'orders.sql could not be written (EACCES)',
    });
    // Saving again clears it.
    expect(await backing.save()).toBe('saved');
    expect(backing.banner.value).toBeNull();
    expect(backing.failure.value).toBeNull();
  });

  it('a reload that fails shows the banner with why, and keeps the text', async () => {
    const { backing, tabText, core, toasts } = await setup();
    tabText.value = 'mine\n';
    vi.spyOn(core.sqlFiles, 'read').mockRejectedValueOnce(
      Object.assign(new Error('Permission denied'), { code: 'IO_ERROR', retryable: false }),
    );
    expect(await backing.reload()).toBe(false);
    expect(toasts).toEqual([]);
    expect(tabText.value).toBe('mine\n');
    expect(backing.banner.value).toBe('readFailed');
    expect(backing.failure.value).toEqual({ name: 'orders.sql', reason: 'Permission denied' });
    backing.dismiss();
    expect(backing.banner.value).toBeNull();
    expect(backing.failure.value).toBeNull();
  });

  it('restores a draft against the disk by the restore table', async () => {
    const { backing, tabText, outside, file, read } = await setup('saved\n');
    const payload = file.value!;
    // A restart: unsaved changes from last time, disk unchanged.
    const restarted = async (draft: string | null) => {
      file.value = { ...payload, modified: true };
      tabText.value = draft ?? '';
      await backing.restore(draft);
    };
    await restarted('saved, edited\n');
    expect([tabText.value, backing.modified.value, backing.banner.value]).toEqual([
      'saved, edited\n',
      true,
      null,
    ]);
    // The disk changed and the draft had no changes: reloaded.
    await outside('theirs\n');
    await restarted('saved\n');
    expect([tabText.value, backing.modified.value]).toEqual(['theirs\n', false]);
    expect(file.value?.diskHash).not.toBe(read.hash);
    // Both changed: the banner.
    await restarted('mine\n');
    expect([tabText.value, backing.modified.value, backing.banner.value]).toEqual([
      'mine\n',
      true,
      'changedOnDisk',
    ]);
  });
});
