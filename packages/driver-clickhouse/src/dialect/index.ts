import { suiteError } from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';

import { literal } from './literals';
import { qualify, quoteIdentifier } from './quote';
import { countSql, selectSql } from './select';
import { structureSql } from './structure';
import { CLICKHOUSE_TYPES } from './types';

// The ClickHouse Dialect (spec 02 §7.5, WP 5.5 plan §2.13). Pure and deterministic. Row edits are off
// (`rowEdits: false`): ClickHouse runs updates and deletes later, as mutations, so `rowChanges` writes a plain INSERT
// only, which the conformance suite seeds its probe tables with, and refuses the rest. Parameters bind as `?`.

const rowChanges: Dialect['rowChanges'] = ({ ref, structure, changes }) =>
  changes.map((c) => {
    if (c.op !== 'insert')
      throw suiteError(
        'UNSUPPORTED',
        'ClickHouse runs updates and deletes later, as mutations, so rows aren’t edited here.',
        {
          hint: 'Change rows with ALTER TABLE … UPDATE or DELETE in a query.',
        },
      );
    // The table's column order, then any other name sorted: the same input always gives the same statement.
    const known = (structure.columns ?? []).map((column) => column.name).filter((name) => name in c.values);
    const columns = [
      ...known,
      ...Object.keys(c.values)
        .filter((name) => !known.includes(name))
        .sort(),
    ];
    return `INSERT INTO ${qualify(ref)} (${columns.map(quoteIdentifier).join(', ')}) VALUES (${columns
      .map((name) => literal(c.values[name] ?? null))
      .join(', ')})`;
  });

/** The same for every server: 25.3, the oldest connect accepts, has everything the dialect writes. */
export function createClickhouseDialect(): Dialect {
  return {
    engine: 'clickhouse',
    sqlToolsDialect: 'clickhouse',
    formatterLanguage: 'clickhouse',
    quoteIdentifier,
    qualify,
    literal,
    select: selectSql,
    count: countSql,
    rowChanges,
    structure: structureSql,
    explain: (sql) => `EXPLAIN indexes = 1 ${sql}`,
    typeCatalog: () => CLICKHOUSE_TYPES.map((type) => structuredClone(type)),
    parameterStyle: 'questionMark',
  };
}
