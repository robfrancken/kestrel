import { createMainClient, createMemoryPair } from '@suite/rpc';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSecretCopier } from '../src/main/copy-secret';
import { serveMainRpc } from '../src/main/main-rpc';
import { createSecretService } from '../src/main/secrets';

// Deploy Phase 4 plan §3.6 (DEPLOY-43; review focus 6, Q11): main.copySecret, the CI private key's only way out of the
// core. Main puts it on the clipboard, never in a window, and clears the clipboard after 60 s if it still holds the
// key; a clipboard the user changed since stays as it is. Only the core reaches it, over its parent port.

const KEY = '-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEA\n-----END OPENSSH PRIVATE KEY-----\n';

function fakeClipboard() {
  const clipboard = {
    text: 'before',
    /** The formats beside the text the last write carried. */
    marks: {} as Record<string, Blob>,
    write: vi.fn((text: string, marks: Record<string, Blob>) => {
      clipboard.text = text;
      clipboard.marks = marks;
      return Promise.resolve();
    }),
    readText: () => clipboard.text,
    clear: vi.fn(() => void (clipboard.text = '')),
  };
  return clipboard;
}

/** A raw platform format, as Electron's ClipboardItem names one. */
const raw = (format: string) => `electron application/osclipboard;format="${format}"`;

afterEach(() => {
  vi.useRealTimers();
});

describe('createSecretCopier', () => {
  it('copies the key, and clears the clipboard after 60 s while it still holds it', async () => {
    vi.useFakeTimers();
    const clipboard = fakeClipboard();
    const copy = createSecretCopier({ clipboard });
    expect(await copy({ secret: KEY })).toEqual({ copied: true });
    expect(clipboard.text).toBe(KEY);
    await vi.advanceTimersByTimeAsync(59_999);
    expect(clipboard.text).toBe(KEY);
    await vi.advanceTimersByTimeAsync(1);
    expect(clipboard.text).toBe('');
    expect(clipboard.clear).toHaveBeenCalledTimes(1);
  });

  it('leaves a clipboard the user changed since', async () => {
    vi.useFakeTimers();
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard })({ secret: KEY });
    clipboard.text = 'the user copied this';
    await vi.advanceTimersByTimeAsync(60_000);
    expect(clipboard.text).toBe('the user copied this');
    expect(clipboard.clear).not.toHaveBeenCalled();
  });

  it('clears the clipboard when the app quits while it still holds the key, and leaves it otherwise', async () => {
    const quits: (() => void)[] = [];
    const onQuit = (listener: () => void) => void quits.push(listener);
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard, onQuit })({ secret: KEY });
    expect(quits).toHaveLength(1);
    quits.forEach((quit) => quit());
    expect(clipboard.text).toBe('');

    const changed = fakeClipboard();
    const quitsToo: (() => void)[] = [];
    await createSecretCopier({ clipboard: changed, onQuit: (listener) => void quitsToo.push(listener) })({
      secret: KEY,
    });
    changed.text = 'the user copied this';
    quitsToo.forEach((quit) => quit());
    expect(changed.text).toBe('the user copied this');
    expect(changed.clear).not.toHaveBeenCalled();
  });

  it('has nothing to clear at quit once the 60 s have cleared it', async () => {
    vi.useFakeTimers();
    const quits: (() => void)[] = [];
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard, onQuit: (listener) => void quits.push(listener) })({ secret: KEY });
    await vi.advanceTimersByTimeAsync(60_000);
    clipboard.text = KEY; // the user copied the same text again, themselves
    quits.forEach((quit) => quit());
    expect(clipboard.clear).toHaveBeenCalledTimes(1);
  });

  it('says not copied when the clipboard refuses it, at once or later', async () => {
    const clipboard = fakeClipboard();
    clipboard.write.mockImplementationOnce(() => {
      throw new Error('no clipboard');
    });
    expect(await createSecretCopier({ clipboard })({ secret: KEY })).toEqual({ copied: false });
    clipboard.write.mockImplementationOnce(() => Promise.reject(new Error('no clipboard')));
    expect(await createSecretCopier({ clipboard })({ secret: KEY })).toEqual({ copied: false });
  });

  // Review of #418: the key's write says it is a secret, in the one write that puts it there.
  it('marks the key concealed and transient on macOS, for clipboard managers and history', async () => {
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard, platform: 'darwin' })({ secret: KEY });
    expect(clipboard.write).toHaveBeenCalledTimes(1);
    expect(clipboard.text).toBe(KEY);
    expect(Object.keys(clipboard.marks)).toEqual([
      raw('org.nspasteboard.ConcealedType'),
      raw('org.nspasteboard.TransientType'),
    ]);
  });

  it('keeps the key out of clipboard history, Cloud Clipboard and clipboard monitors on Windows', async () => {
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard, platform: 'win32' })({ secret: KEY });
    expect(Object.keys(clipboard.marks)).toEqual([raw('ExcludeClipboardContentFromMonitorProcessing')]);
    expect(clipboard.text).toBe(KEY);
  });

  it('writes the key alone on Linux, which has no such convention', async () => {
    const clipboard = fakeClipboard();
    await createSecretCopier({ clipboard, platform: 'linux' })({ secret: KEY });
    expect(clipboard.marks).toEqual({});
    expect(clipboard.text).toBe(KEY);
  });
});

describe('serveMainRpc: main.copySecret', () => {
  const egress = { ledger: () => [] };
  const secrets = createSecretService(
    { isEncryptionAvailable: () => false, getSelectedStorageBackend: () => 'unknown' } as never,
    'linux',
  );

  it('copies what the core sends, and answers only `copied`', async () => {
    const clipboard = fakeClipboard();
    const [coreSide, mainSide] = createMemoryPair();
    serveMainRpc(
      mainSide,
      secrets,
      egress,
      undefined,
      undefined,
      undefined,
      createSecretCopier({ clipboard }),
    );
    const main = createMainClient(coreSide);
    expect(await main.main.copySecret({ secret: KEY })).toEqual({ copied: true });
    expect(clipboard.text).toBe(KEY);
  });

  it('answers UNSUPPORTED without a copier, so the key goes nowhere', async () => {
    const [coreSide, mainSide] = createMemoryPair();
    serveMainRpc(mainSide, secrets, egress);
    await expect(createMainClient(coreSide).main.copySecret({ secret: KEY })).rejects.toMatchObject({
      code: 'UNSUPPORTED',
    });
  });
});
