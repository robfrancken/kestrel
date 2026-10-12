import type { SqlDialect } from '@suite/sql-tools';

import type { EditorSettings, SchemaProvider } from './types';

// The rest of <SqlEditor>'s public surface (spec 02 §9.5), next to the frozen types in types.ts.

export type RunMode = 'statement' | 'selection' | 'all';

export interface RunEvent {
  mode: RunMode;
  sql: string;
  /** UTF-16 document offset of `sql`'s first character (what CodeMirror and `statementAt` use). */
  sqlOffset: number;
}

export interface CursorChangeEvent {
  offset: number;
  selection: { from: number; to: number } | null;
}

export interface ErrorMarker {
  from: number;
  to: number;
  message: string;
}

export interface SqlEditorProps {
  modelValue: string;
  dialect: SqlDialect;
  schemaProvider?: SchemaProvider;
  readOnly?: boolean;
  errorMarkers?: ErrorMarker[];
  settings: EditorSettings;
  /** Command id → key ('Mod+Shift+Enter'), from the user's overrides; '' unbinds. */
  keymap?: Record<string, string>;
  /** Shown inline when Mod+Enter finds no statement at the cursor. WP 2.3 passes the localized text. */
  noStatementHint?: string;
  /** CodeMirror phrases (search panel and so on), for localization. */
  phrases?: Record<string, string>;
  /** The text area's accessible name (WP 3.6, A11Y-5); the host passes it localized. */
  label?: string;
}

/** What a template ref to <SqlEditor> exposes. */
export interface SqlEditorApi {
  focus(): void;
  setCursor(offset: number): void;
  revealRange(from: number, to: number): void;
  /** Emits `format`; the owner formats with sql-tools and sets the value (undo is kept). */
  format(): void;
  /** Replaces the whole text with `fn(text)` in one undoable transaction. */
  formatWith(fn: (sql: string) => string): void;
  insertText(text: string): void;
  /**
   * Runs one of the editor's own commands by the id its `keymap` prop uses ('editor.find', 'editor.toggleComment',
   * …), focusing the editor first. False when the id isn't an editor command or the command did nothing.
   */
  exec(commandId: string): boolean;
}
