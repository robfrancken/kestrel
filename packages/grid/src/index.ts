/** Placeholder: WP 1.9 implements this package (docs/superpowers/specs/2026-09-30-suite/wp/). */
export const packageName = '@suite/grid' as const;

// WP 0.2: the grid's contract types (spec 02 §9.4).
export type { GridColumn, GridEditState, GridMenuItem, GridTarget, RowSource } from './types';
