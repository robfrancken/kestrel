import type { MainMethods } from '@suite/contracts';

// Deploy Phase 4 plan §3.6 and Q11 (DEPLOY-43; review focus 6): main.copySecret, the only way a private key the core
// made leaves it (push-to-deploy's CI key). Main puts it on the clipboard, never in a window, logs nothing of it, and
// clears the clipboard after 60 s, or when the app quits before then (review of #411), if it still holds the key; a
// clipboard the user changed since stays as it is. Only the core reaches it, over its parent port: renderers have no
// route to `main.*`.
//
// The one write that puts the key there also says it is a secret (review of #418): on macOS, nspasteboard.org's
// concealed and transient types, which clipboard managers and history tools honour; on Windows, the format that keeps
// it out of clipboard history, Cloud Clipboard and clipboard monitors. Electron 44 writes those as raw platform formats
// with no native module. Linux has no such convention.

type Params = MainMethods['main.copySecret']['params'];
type Result = MainMethods['main.copySecret']['result'];

/** How long the key may stay on the clipboard. */
export const SECRET_CLIPBOARD_MS = 60_000;

export interface SecretClipboard {
  /** Writes `text` and `marks` (other formats, as Electron's ClipboardItem names them) in one write. */
  write(text: string, marks: Record<string, Blob>): Promise<void> | void;
  readText(): string | Promise<string>;
  clear(): void;
}

export type SecretCopier = (params: Params) => Promise<Result>;

/** A raw platform format, as Electron's ClipboardItem names one. */
const raw = (format: string): string => `electron application/osclipboard;format="${format}"`;

/** The formats that mark a secret on `platform`. Neither Windows nor a clipboard manager reads their bytes. */
function marksFor(platform: NodeJS.Platform): Record<string, Blob> {
  const mark = (): Blob => new Blob([new Uint8Array(4)]);
  if (platform === 'darwin')
    return {
      [raw('org.nspasteboard.ConcealedType')]: mark(),
      [raw('org.nspasteboard.TransientType')]: mark(),
    };
  if (platform === 'win32') return { [raw('ExcludeClipboardContentFromMonitorProcessing')]: mark() };
  return {};
}

export function createSecretCopier({
  clipboard,
  onQuit,
  platform = process.platform,
}: {
  clipboard: SecretClipboard;
  /** Calls the listener as the app quits (`will-quit`). */
  onQuit?: (listener: () => void) => void;
  platform?: NodeJS.Platform;
}): SecretCopier {
  /** The key on the clipboard that its 60 s haven't cleared yet. */
  let pending: string | null = null;
  const clearIfStill = (secret: string): void => {
    const check = (text: string) => {
      if (text === secret) clipboard.clear();
    };
    try {
      const text = clipboard.readText();
      if (typeof text === 'string') check(text);
      else void text.then(check, () => undefined);
    } catch {
      // A clipboard that can't be read can't be checked: it stays as it is.
    }
  };
  onQuit?.(() => {
    if (pending !== null) clearIfStill(pending);
    pending = null;
  });
  return async ({ secret }) => {
    try {
      await clipboard.write(secret, marksFor(platform));
    } catch {
      return { copied: false };
    }
    pending = secret;
    const timer = setTimeout(() => {
      if (pending === secret) pending = null;
      clearIfStill(secret);
    }, SECRET_CLIPBOARD_MS);
    timer.unref?.();
    return { copied: true };
  };
}
