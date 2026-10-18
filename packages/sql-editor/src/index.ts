import { defineAsyncComponent } from 'vue';

// <SqlEditor> (spec 02 §9.5). An async component: CodeMirror loads with the first editor, not in the initial bundle
// (spec 03 §12).
export const SqlEditor = defineAsyncComponent(() => import('./SqlEditorImpl.vue'));

export type {
  CursorChangeEvent,
  ErrorMarker,
  ExCommandEvent,
  KeyBindings,
  RunEvent,
  RunMode,
  SqlEditorApi,
  SqlEditorProps,
} from './api';
// WP 0.2: the editor's contract types (spec 02 §9.5).
export type { EditorSettings, SchemaProvider } from './types';
