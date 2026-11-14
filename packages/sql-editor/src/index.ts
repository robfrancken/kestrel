import { defineAsyncComponent } from 'vue';

// <SqlEditor> (spec 02 §9.5). An async component: CodeMirror loads with the first editor, not in the initial bundle
// (spec 03 §12).
export const SqlEditor = defineAsyncComponent(() => import('./SqlEditorImpl.vue'));

// <SqlDiffView> (WP 5.12): two read-only SQL texts side by side. Async too; @codemirror/merge loads with the first one.
export const SqlDiffView = defineAsyncComponent(() => import('./diff/SqlDiffView.vue'));

export type {
  CursorChangeEvent,
  EditorSnippet,
  AiMarksSnapshot,
  EditorSuggestion,
  ErrorMarker,
  ExCommandEvent,
  KeyBindings,
  RunEvent,
  RunMode,
  SqlDiffViewProps,
  SqlEditorApi,
  SqlEditorProps,
  SuggestionChoice,
} from './api';
// WP 0.2: the editor's contract types (spec 02 §9.5).
export type { EditorSettings, SchemaProvider } from './types';
