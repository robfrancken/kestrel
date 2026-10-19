import { defineAsyncComponent } from 'vue';

// <PhpEditor>: an async component, so CodeMirror and its PHP grammar load with the first scratchpad tab, not in the
// initial bundle (spec 03 §12).
export const PhpEditor = defineAsyncComponent(() => import('./PhpEditorImpl.vue'));

export type { PhpEditorSettings } from './php-editor/extensions';
export type { LensMark } from './LensGutter';
