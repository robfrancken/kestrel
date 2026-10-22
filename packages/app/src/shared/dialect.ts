import type { EngineId } from '@suite/contracts';
import { dialectOfEngine, type SqlDialect } from '@suite/sql-tools';

// The @suite/sql-tools dialect an engine's SQL is written in, for features that highlight, split, quote or classify
// it (WP 5.12 §2.7). It is the app's only copy (WP 5.7): every feature takes an engine's dialect from here, and the
// map itself is sql-tools', which the core's fallback and the mock share.

export function dialectOf(engine: EngineId | null | undefined): SqlDialect {
  return dialectOfEngine(engine);
}
