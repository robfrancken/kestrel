import { genericRules } from './generic';
import type { EngineRules } from './index';

// SQLite (WP 5.12 §2.3): one schema per file, types by their declared text in any case, and every ALTER that
// touches keys rebuilds the table, foreign keys included.

export const sqliteRules: EngineRules = {
  ...genericRules,
  family: 'sqlite',
  qualifier: () => null,
  typeOf: (column) => column.dataType.trim().toLowerCase(),
  inlineForeignKeys: true,
};
