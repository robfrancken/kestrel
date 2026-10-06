import type { SqlDialect } from '@suite/sql-tools';

import { dialectFor } from '../dialects';

// Keyword completions per dialect, from lang-sql's dialect definitions. StandardSQL defines none of its own (lang-sql
// keeps its defaults private), so the generic dialect gets the common core below.

const STANDARD = `
  all alter and any as asc avg begin between by case cast check column commit constraint count create cross current_date
  current_time current_timestamp default delete desc distinct drop else end except exists false fetch first foreign
  from full grant group having in index inner insert intersect into is join key left like limit max min natural not
  null offset on or order outer primary references right rollback select set sum table then true union unique update
  using values view when where with`;

const STANDARD_TYPES =
  'bigint boolean char date decimal double float int integer numeric real smallint text time timestamp varchar';

const cache = new Map<SqlDialect, { keywords: string[]; types: string[] }>();

const split = (list: string): string[] =>
  [...new Set(list.split(/\s+/).filter(Boolean))].map((w) => w.toUpperCase());

export function keywordsFor(dialect: SqlDialect): { keywords: string[]; types: string[] } {
  let found = cache.get(dialect);
  if (!found) {
    const { spec } = dialectFor(dialect);
    found = { keywords: split(spec.keywords ?? STANDARD), types: split(spec.types ?? STANDARD_TYPES) };
    cache.set(dialect, found);
  }
  return found;
}
