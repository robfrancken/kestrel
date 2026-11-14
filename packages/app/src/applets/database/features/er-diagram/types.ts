import type { RelatedDepth } from './model/related';

// The ER diagram tab's saved state (WP 5.8 plan §2.6): its scope and how it shows it. The structures, the layout and
// the view aren't saved: a restored tab reads them again.

export const ER_DIAGRAM_TAB = 'erDiagram';

/** More tables than this in a scope open the picker instead of the whole diagram (plan Q4). */
export const DIAGRAM_MAX_TABLES = 500;

/** The whole scope, or one table and the tables within `depth` keys of it. */
export type DiagramMode = 'schema' | 'related';

export interface ErDiagramPayload {
  database: string | null;
  schema: string | null;
  mode: DiagramMode;
  /** Related mode's first table, by name, in the tab's scope. */
  start: string | null;
  depth: RelatedDepth;
  /** Key columns only. */
  compact: boolean;
}
