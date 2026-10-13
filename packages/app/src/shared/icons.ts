import {
  Activity,
  CircleCheck,
  CircleSlash,
  CircleX,
  Clock,
  Eraser,
  FileCode,
  FileInput,
  Filter,
  Globe,
  ListChecks,
  LoaderCircle,
  ScrollText,
  SkipForward,
  SquareTerminal,
  TableProperties,
  Trash2,
  Upload,
} from '@lucide/vue';
import type { Component } from 'vue';

// One icon per concept and one concept per icon (WP 3.6, CONS-13, CONS-14). Features take an icon from here when
// the concept is one of these, so a filter, a clear or a failed status looks the same everywhere.

export const ICONS = {
  filter: Filter,
  /** Opens SQL in a query tab ("Open in query tab", "Open in new tab"). */
  openInQueryTab: SquareTerminal,
  /** A query tab or a saved query: SQL you edit. */
  query: FileCode,
  /** Empties a list (console, history). */
  clear: Eraser,
  /** Deletes one thing. */
  delete: Trash2,
  import: Upload,
  runAll: ListChecks,
  jobs: Activity,
  foreignTable: Globe,
  structure: TableProperties,
  ddl: ScrollText,
  runSqlFile: FileInput,
} as const satisfies Record<string, Component>;

/** Statements, steps, jobs and history entries. */
export const STATUS_ICONS = {
  pending: Clock,
  running: LoaderCircle,
  ok: CircleCheck,
  error: CircleX,
  cancelled: CircleSlash,
  skipped: SkipForward,
} as const satisfies Record<string, Component>;
