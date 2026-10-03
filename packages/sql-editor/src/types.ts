import type { CompletionSchema } from '@freetable/contracts';

// Spec 02 §9.5: what <SqlEditor> needs from its host. WP 1.10 builds the editor on these.

export interface EditorSettings {
  /** '' = system monospace. */
  fontFamily: string;
  fontSize: number;
  tabSize: number;
  lineNumbers: boolean;
  wordWrap: boolean;
  autocomplete: boolean;
}

export interface SchemaProvider {
  /** Cached by the caller. */
  load(): Promise<CompletionSchema>;
  columns(schema: string | null, table: string): Promise<{ name: string; dataType: string }[]>;
}
