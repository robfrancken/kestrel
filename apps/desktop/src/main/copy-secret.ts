import type { MainMethods } from '@suite/contracts';

// Deploy Phase 4 plan §3.6 and Q11 (DEPLOY-43; review focus 6): main.copySecret, the only way a private key the core
// made leaves it (push-to-deploy's CI key). Main puts it on the clipboard, never in a window, logs nothing of it, and
// clears the clipboard after 60 s, or when the app quits before then (review of #411), if it still holds the key; a
// clipboard the user changed since stays as it is. Only the core reaches it, over its parent port: renderers have no
// route to `main.*`.

type Params = MainMethods['main.copySecret']['params'];
type Result = MainMethods['main.copySecret']['result'];

/** How long the key may stay on the clipboard. */
export const SECRET_CLIPBOARD_MS = 60_000;

export interface SecretClipboard {
  writeText(text: string): void;
  readText(): string | Promise<string>;
  clear(): void;
}

export type SecretCopier = (params: Params) => Result;

export function createSecretCopier({
  clipboard,
  onQuit,
}: {
  clipboard: SecretClipboard;
  /** Calls the listener as the app quits (`will-quit`). */
  onQuit?: (listener: () => void) => void;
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
  return ({ secret }) => {
    try {
      clipboard.writeText(secret);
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
