import { createApp, type App, type Component } from 'vue';

import type { FeatureContext } from '../../../../../shell/types';
import { STRUCTURE_CONTEXT } from './context';

// The object dialogs (drop, truncate, rename, create schema and database) open from menus and the palette, where
// the shell renders nothing of this feature and has no extension point for a feature's own dialog. So, like the
// import wizard (WP 2.8), a dialog mounts as a small app of its own next to the shell's, with the feature context
// provided. One at a time; it unmounts when it closes and when the feature is disposed.

let mounted: { app: App; el: HTMLElement } | null = null;

export function closeDialog(): void {
  if (!mounted) return;
  mounted.app.unmount();
  mounted.el.remove();
  mounted = null;
}

/** Shows `component` with `props` (plus an `onClose` that unmounts it), replacing any open dialog. */
export function openDialog(
  feature: FeatureContext,
  component: Component,
  props: Record<string, unknown>,
): void {
  closeDialog();
  const el = document.createElement('div');
  el.dataset['testid'] = 'structure.dialogRoot';
  document.body.append(el);
  const app = createApp(component, { ...props, onClose: closeDialog });
  app.provide(STRUCTURE_CONTEXT, feature);
  mounted = { app, el };
  app.mount(el);
}
