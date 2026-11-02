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

/** The editor's key bindings (WP 10.3): CodeMirror's defaults or Vim. */
export type KeyBindings = 'default' | 'vim';

/** A Vim ex command the host carries out: `:w` writes, `:q` quits, `:wq` and `:x` do both. */
export interface ExCommandEvent {
  name: 'write' | 'quit' | 'writeQuit';
}

/**
 * A snippet the editor offers in completion (WP 5.13): typing a prefix of `prefix` offers it, labelled by `prefix` with
 * `name` beside it. `body` is CodeMirror snippet text: `${1:placeholder}` and `${name}` are tab stops, `\{` and `\}`
 * literal braces.
 */
export interface EditorSnippet {
  prefix: string;
  name: string;
  body: string;
  description?: string;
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
  /** 'vim' turns on Vim key bindings (WP 10.3). The extension loads the first time an editor asks for it. */
  keyBindings?: KeyBindings;
  /**
   * In Vim mode, key specs ('Ctrl+W', 'Mod+T') that always reach the app instead of Vim: the chords of the app
   * commands enabled while the editor has focus.
   */
  reservedKeys?: string[];
  /** Snippets offered in completion (WP 5.13), by prefix. Ignored while `settings.autocomplete` is off. */
  snippets?: EditorSnippet[];
  /**
   * AI marks to restore, read once on mount (WP 5.17): what `aiMarks()` exported before the editor unmounted. They come
   * back only when `text` equals `modelValue`; over other text, a snapshot with any mark marks the whole text, so a
   * run asks more, never less.
   */
  aiMarks?: AiMarksSnapshot | null;
}

/** The editor's AI marks and the exact text they apply to (WP 5.17). Ranges are UTF-16 [from, to), sorted. */
export interface AiMarksSnapshot {
  text: string;
  ranges: [number, number][];
}

/** An AI suggestion for the editor to show (WP 5.17). Offsets are UTF-16 document positions. */
export interface EditorSuggestion {
  /** The range Accept replaces; `from` equals `to` for an insert. */
  from: number;
  to: number;
  text: string;
  /** 'insert' shows the text below the line; 'diff' strikes the lines it deletes in place, the added lines below. */
  mode: 'insert' | 'diff';
}

/** The user's answer to a suggestion: Accept (inserted, never run), Reject, or Retry (ask the AI again). */
export type SuggestionChoice = 'accept' | 'reject' | 'retry';

/** <SqlDiffView>'s props (WP 5.12): two read-only texts side by side, their differences marked. */
export interface SqlDiffViewProps {
  /** The left text (in a schema diff, the source's DDL). */
  left: string;
  /** The right text (in a schema diff, the target's DDL). */
  right: string;
  dialect: SqlDialect;
  /** The editor settings; autocomplete is always off. */
  settings: EditorSettings;
  /** Each side's accessible name; the host passes them localized. */
  leftLabel: string;
  rightLabel: string;
  /** CodeMirror phrases ('$ unchanged lines' on a collapsed run), for localization. */
  phrases?: Record<string, string>;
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
   * Inserts CodeMirror snippet text over the selection (WP 5.13), selects its first tab stop and focuses the editor;
   * Tab and Shift+Tab move between the stops, Escape leaves them.
   */
  insertSnippet(body: string): void;
  /**
   * Runs one of the editor's own commands by the id its `keymap` prop uses ('editor.find', 'editor.toggleComment',
   * …), focusing the editor first. False when the id isn't an editor command or the command did nothing.
   */
  exec(commandId: string): boolean;
  /**
   * Shows an AI suggestion (WP 5.17) with Accept (Tab), Reject (Escape) and Retry (Mod+L), labelled through `phrases`
   * ('AI suggestion', 'Accept', 'Reject', 'Retry'). Accept replaces the range in one undoable step and marks what it
   * inserted as AI text; it never runs anything. An edit of the document, a new suggestion or unmounting rejects it,
   * and the editor runs nothing while it shows. A read-only editor rejects it at once.
   */
  showSuggestion(suggestion: EditorSuggestion): Promise<SuggestionChoice>;
  /** True while a suggestion shows: its keys (Tab, Escape, Mod+L) are the editor's, not the host's. */
  suggestionShowing(): boolean;
  /**
   * True when any character in [from, to) is AI text: accepted from a suggestion, written by a change that replaced
   * such text (Format, a host sync, find-and-replace, a paste), or pasted from a copy of it in one of the app's
   * editors. A run of such a range goes with origin `ai`.
   */
  aiTextIn(from: number, to: number): boolean;
  /**
   * The AI marks with the text they apply to, for a host whose editor unmounts (a query tab off screen) to pass back
   * as the `aiMarks` prop when it mounts again.
   */
  aiMarks(): AiMarksSnapshot;
  /** The cursor's position in the window, to open a box above it; null when it isn't drawn. */
  cursorCoords(): { left: number; top: number; bottom: number } | null;
}
