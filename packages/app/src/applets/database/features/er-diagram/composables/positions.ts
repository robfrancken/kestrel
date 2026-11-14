import { DIAGRAM_MAX_TABLES } from '../types';

// Saved positions (WP 5.8 plan §2.6): the tables the user moved in a scope's whole diagram, in uiState, by table key.
// What the store hands back is checked, entry by entry: anything malformed is left out, never thrown, and at most
// DIAGRAM_MAX_TABLES entries are read. The entries go into a Map, so no key can reach an object's prototype.

export interface Point {
  x: number;
  y: number;
}

export type Positions = Map<string, Point>;

const VERSION = 1;

export interface PositionsValue {
  version: typeof VERSION;
  positions: Record<string, [number, number]>;
}

export const layoutKey = (connectionId: string, database: string | null, schema: string | null): string =>
  `erDiagram.layout:${connectionId}:${database ?? ''}.${schema ?? ''}`;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

export function parsePositions(value: unknown): Positions {
  const positions: Positions = new Map();
  if (typeof value !== 'object' || value === null) return positions;
  const { version, positions: saved } = value as { version?: unknown; positions?: unknown };
  if (version !== VERSION || typeof saved !== 'object' || saved === null || Array.isArray(saved))
    return positions;
  for (const [key, point] of Object.entries(saved)) {
    if (positions.size >= DIAGRAM_MAX_TABLES) break;
    if (Array.isArray(point) && point.length === 2 && finite(point[0]) && finite(point[1]))
      positions.set(key, { x: point[0], y: point[1] });
  }
  return positions;
}

/** What to save: the positions of the tables in `keep`, in whole pixels. */
export function positionsValue(positions: Positions, keep: ReadonlySet<string>): PositionsValue {
  return {
    version: VERSION,
    positions: Object.fromEntries(
      [...positions]
        .filter(([key]) => keep.has(key))
        .map(([key, p]) => [key, [Math.round(p.x), Math.round(p.y)]]),
    ),
  };
}
