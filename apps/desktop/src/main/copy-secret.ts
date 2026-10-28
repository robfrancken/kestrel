import type { MainMethods } from '@suite/contracts';

// Deploy Phase 4 plan §3.6 and Q11 (DEPLOY-43; review focus 6): main.copySecret, the only way a private key the core
// made leaves it (push-to-deploy's CI key). Main puts it on the clipboard, never in a window, logs nothing of it, and
// clears the clipboard after 60 s if it still holds the key; a clipboard the user changed since stays as it is. Only
// the core reaches it, over its parent port: renderers have no route to `main.*`.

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

export function createSecretCopier({ clipboard }: { clipboard: SecretClipboard }): SecretCopier {
  return ({ secret }) => {
    try {
      clipboard.writeText(secret);
    } catch {
      return { copied: false };
    }
    const timer = setTimeout(() => {
      void Promise.resolve(clipboard.readText()).then(
        (text) => {
          if (text === secret) clipboard.clear();
        },
        () => undefined,
      );
    }, SECRET_CLIPBOARD_MS);
    timer.unref?.();
    return { copied: true };
  };
}
