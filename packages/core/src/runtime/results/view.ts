import type Database from 'better-sqlite3';

import { createTables, type SpillTables } from './spill-tier';

// results.view (spec 01 §4.3): a sorted and/or filtered copy of a spilled result, materialized with one
// INSERT … SELECT … ORDER BY in the spill database. Nulls sort last ascending and first descending (as the mock core
// and Postgres order them); ties keep source order. The quick filter matches the lower-cased text of any cell, with
// LIKE wildcards in the filter taken literally.

export interface ViewSpec {
  /** Column index and direction per sort key, most significant first. */
  sort: { column: number; desc: boolean }[];
  filterText: string | null;
}

/** `text` as a LIKE pattern matching it anywhere, with `\` escaping `%`, `_` and `\`. */
export function containsPattern(text: string): string {
  return `%${text.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Fills `target` (new tables) from `source` and returns the number of rows. */
export function buildView(
  db: Database.Database,
  source: SpillTables,
  target: SpillTables,
  columnCount: number,
  spec: ViewSpec,
): number {
  createTables(db, target, columnCount);
  const keys = Array.from({ length: columnCount }, (_, c) => `k${c}`);
  const order = [
    ...spec.sort.map(({ column, desc }) => `k${column} ${desc ? 'DESC NULLS FIRST' : 'ASC NULLS LAST'}`),
    'i',
  ].join(', ');
  const filtered = spec.filterText !== null && spec.filterText !== '';
  const where = filtered ? "WHERE ft LIKE ? ESCAPE '\\'" : '';
  const columns = ['cells', 'big', 'ft', ...keys].join(', ');
  const params = filtered ? [containsPattern(spec.filterText ?? '')] : [];
  db.transaction(() => {
    db.prepare(
      `INSERT INTO ${target.rows} (${columns}, src) SELECT ${columns}, i FROM ${source.rows} ${where} ORDER BY ${order}`,
    ).run(...params);
    db.prepare(
      `INSERT INTO ${target.side} (i, c, v) SELECT n.i, b.c, b.v FROM ${target.rows} n ` +
        `JOIN ${source.side} b ON b.i = n.src WHERE n.big = 1`,
    ).run();
  })();
  return db.prepare<[], number>(`SELECT count(*) FROM ${target.rows}`).pluck().get() ?? 0;
}
