import type { SavedQuery } from '@suite/contracts';
import { createApp, inject, type App, type InjectionKey } from 'vue';

import type { FeatureContext } from '#app/shell/types';
import { createLibrary, followChanges, type Library } from './library';

// One library per window, shared by the panel and the save dialog, so a save shows up in an open panel. The save
// dialog is mounted as a small app of its own next to the shell's (the shell has no extension point for a feature's
// own dialog), with the feature context injected.

export interface SaveDialogArgs {
  sql: string;
  connectionId: string | null;
  /** Update this saved query instead of creating one. */
  savedQueryId?: string;
}

let feature: FeatureContext | null = null;
let library: Library | null = null;

export function attach(ctx: FeatureContext): () => void {
  feature = ctx;
  library = createLibrary(ctx.core.savedQueries);
  const unfollow = followChanges(library, ctx.core);
  return () => {
    unfollow();
    closeSaveDialog(null);
    feature = null;
    library = null;
  };
}

export function useLibrary(): Library {
  if (!library) throw new Error('The saved-queries feature is not set up');
  return library;
}

export interface SaveDialogContext {
  feature: FeatureContext;
  library: Library;
  args: SaveDialogArgs;
  close: (result: SavedQuery | null) => void;
}

const SAVE_CONTEXT: InjectionKey<SaveDialogContext> = Symbol('saved-queries.save');

export function useSaveDialog(): SaveDialogContext {
  const context = inject(SAVE_CONTEXT, null);
  if (!context) throw new Error('The save dialog was mounted without its context');
  return context;
}

let mounted: { app: App; el: HTMLElement; resolve: (result: SavedQuery | null) => void } | null = null;

export function closeSaveDialog(result: SavedQuery | null): void {
  if (!mounted) return;
  const { app, el, resolve } = mounted;
  mounted = null;
  app.unmount();
  el.remove();
  resolve(result);
}

/** Shows the save dialog; resolves with the saved query, or null when cancelled. Replaces a dialog already open. */
export async function openSaveDialog(args: SaveDialogArgs): Promise<SavedQuery | null> {
  if (!feature || !library) return null;
  const context = { feature, library };
  closeSaveDialog(null);
  const { default: SaveDialog } = await import('../components/SaveDialog.vue');
  closeSaveDialog(null);
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.dataset['testid'] = 'saved-queries.root';
    document.body.append(el);
    const app = createApp(SaveDialog);
    app.provide(SAVE_CONTEXT, { ...context, args, close: closeSaveDialog });
    mounted = { app, el, resolve };
    app.mount(el);
  });
}
