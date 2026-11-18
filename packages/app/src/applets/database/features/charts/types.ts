import { ChartSpecSchema, type ChartSpec } from '@suite/contracts';

// The charts feature's own types and caps (WP 5.15 plan §2.4, §2.5).

/** Series a chart draws: the theme has five chart colours, used in order and never cycled (plan Q7). */
export const SERIES_SHOWN_MAX = 5;
/** A scatter tells at most three series apart in every theme (the palette's all-pairs check). */
export const SCATTER_SERIES_MAX = 3;
/** A pie's coloured slices; the rest are one Other slice. */
export const PIE_SLICES_MAX = 5;

/** What the chart keeps in its query tab's payload (through the result view host). */
export interface ChartViewState {
  version: 1;
  /** null: follow the suggestion. */
  spec: ChartSpec | null;
  /** The statement whose result the chart draws after a new run. */
  statementIndex: number | null;
  show: 'chart' | 'data';
}

export const DEFAULT_VIEW_STATE: ChartViewState = { version: 1, spec: null, statementIndex: null, show: 'chart' };

/** The state the tab's payload holds, or the default when it is missing, from another version, or malformed. */
export function readViewState(raw: unknown): ChartViewState {
  if (raw === null || typeof raw !== 'object') return DEFAULT_VIEW_STATE;
  const { version, spec, statementIndex, show } = raw as Record<string, unknown>;
  const parsed = spec === null ? null : ChartSpecSchema.safeParse(spec);
  const index = statementIndex === null || (Number.isInteger(statementIndex) && (statementIndex as number) >= 0);
  if (version !== 1 || (parsed !== null && !parsed.success) || !index || (show !== 'chart' && show !== 'data'))
    return DEFAULT_VIEW_STATE;
  return { version: 1, spec: parsed?.data ?? null, statementIndex: statementIndex as number | null, show };
}
