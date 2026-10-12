import { onScopeDispose, shallowRef, watch, type Ref, type WatchSource } from 'vue';

// Whether another feature's dialog is open (Open Anything, the command palette, a confirmation). A connection the app
// opens on its own (a restored window) waits for it to close instead of opening its dialogs over it, so it never takes
// focus from what the user is doing. Ours carry test ids that start with `connections.`.

const SELECTOR = '[role="dialog"], [role="alertdialog"]';

function otherDialogOpen(): boolean {
  for (const el of document.querySelectorAll(SELECTOR))
    if (!(el.getAttribute('data-testid') ?? '').startsWith('connections.')) return true;
  return false;
}

/** Watches the page only while `wanted` is true (something of ours is waiting to show). */
export function useOtherDialogOpen(wanted: WatchSource<boolean>): Readonly<Ref<boolean>> {
  const open = shallowRef(false);
  let observer: MutationObserver | null = null;
  const stop = (): void => {
    observer?.disconnect();
    observer = null;
  };
  watch(
    wanted,
    (active) => {
      stop();
      if (!active || typeof MutationObserver === 'undefined') {
        open.value = false;
        return;
      }
      open.value = otherDialogOpen();
      observer = new MutationObserver(() => {
        open.value = otherDialogOpen();
      });
      observer.observe(document.body, { childList: true, subtree: true });
    },
    { immediate: true },
  );
  onScopeDispose(stop);
  return open;
}
