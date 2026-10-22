import type { CheckDef, ColumnDef, TableStructure } from '@suite/contracts';

import { genericRules } from './generic';
import type { EngineRules } from './index';

// MySQL and MariaDB (WP 5.12 §2.3, Q3): defaults arrive normalised by the driver; integer display widths don't
// count, except tinyint(1); MariaDB's JSON (longtext with a json_valid check) is MySQL's json; DEFINER is the
// owner. AUTO_INCREMENT= counters are never compared (they aren't in the model).

const DISPLAY_WIDTH = /^(tinyint|smallint|mediumint|int|integer|bigint)\(\d+\)/;
const DEFINER =
  /\s*\bDEFINER\s*=\s*(?:`(?:[^`]|``)*`|'(?:[^']|'')*'|[\w.%-]+)@(?:`(?:[^`]|``)*`|'(?:[^']|'')*'|[\w.%-]+)/i;

/** The column a MariaDB JSON check guards: `json_valid(`doc`)`. */
const jsonCheckColumn = (check: CheckDef): string | null =>
  /^\(?\s*json_valid\(\s*`((?:[^`]|``)+)`\s*\)\s*\)?$/i
    .exec(check.expression.trim())?.[1]
    ?.replaceAll('``', '`') ?? null;

/** The DDL without its `DEFINER=user@host` clause; `SQL SECURITY DEFINER` stays. */
export const stripDefiner = (ddl: string): string => ddl.replace(DEFINER, '');

const isMariaJson = (column: ColumnDef, table: TableStructure): boolean =>
  column.baseType.toLowerCase() === 'longtext' &&
  table.checks.some((c) => jsonCheckColumn(c) === column.name);

export const mysqlRules: EngineRules = {
  ...genericRules,
  family: 'mysql',
  qualifier: (scope) => scope.database,
  typeOf(column, table) {
    if (isMariaJson(column, table)) return 'json';
    const type = column.dataType.trim().toLowerCase();
    return type.startsWith('tinyint(1)') ? type : type.replace(DISPLAY_WIDTH, '$1');
  },
  impliedCheck(check, table) {
    const name = jsonCheckColumn(check);
    return name !== null && table.columns.some((c) => c.name === name && isMariaJson(c, table));
  },
  stripOwner: stripDefiner,
  tableOptions(table, sameEngine) {
    const options: Record<string, string> = {};
    if (table.info['engine']) options['engine'] = table.info['engine'];
    // Collation names differ between MySQL and MariaDB versions; across the two, the target's default stays.
    if (sameEngine && table.info['collation']) options['collation'] = table.info['collation'];
    return options;
  },
};
