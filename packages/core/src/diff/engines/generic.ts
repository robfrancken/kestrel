import type { EngineRules } from './index';

// Any engine without rules of its own (WP 5.12 §2.3): exact text, qualified by schema when it has one. It keeps
// schema diff usable on new engines, with more noise.

export const genericRules: EngineRules = {
  family: 'generic',
  qualifier: (scope) => scope.schema,
  typeOf: (column) => column.dataType,
  impliedCheck: () => false,
  ownerOf: () => null,
  tablespaceOf: () => null,
  stripOwner: (ddl) => ddl,
  inlineForeignKeys: false,
  viewsPinTables: false,
  tableOptions: () => ({}),
};
