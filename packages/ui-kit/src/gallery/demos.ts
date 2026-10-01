/// <reference types="vite/client" />
import type { Component } from 'vue';

const modules = import.meta.glob<{ default: Component }>('./demos/*Demo.vue', { eager: true });

/** The component family a demo file shows: './demos/AlertDialogDemo.vue' → 'alert-dialog'. */
export function familyId(file: string): string {
  const pascal = /\/([A-Za-z]+)Demo\.vue$/.exec(file)?.[1] ?? file;
  return pascal.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();
}

/** One demo per shadcn-vue component family, sorted by family id. */
export const GALLERY_DEMOS: readonly { id: string; component: Component }[] = Object.entries(modules)
  .map(([file, module]) => ({ id: familyId(file), component: module.default }))
  .sort((a, b) => a.id.localeCompare(b.id));
