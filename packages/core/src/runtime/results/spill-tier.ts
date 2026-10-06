import type { CellValue } from '@suite/contracts';
import type Database from 'better-sqlite3';

import { decodeCell, decodeRow, encodeCell, encodeRow, filterText, sortKey } from './encode';
import type { SpillDb } from './spill-db';
import { fullValue, windowRow } from './values';

// One result in the spill database. Table r<n> holds a row per result row, 1-based in `i`: the window form of its cells
// (`cells`), whether any cell has a full value in the side table (`big`), its quick-filter text (`ft`) and one sort
// key per column (`k0`, `k1`, …); a view's rows also record their source row (`src`). Table b<n> holds the full values that windows don't show: binary bytes and values
// over the large threshold.

export interface SpillTables {
  rows: string;
  side: string;
}

type Statement = Database.Statement<unknown[], unknown>;

export class SpillTier {
  readonly tables: SpillTables;
  count = 0;
  private readonly db: Database.Database;
  private readonly insertRow: Statement;
  private readonly insertSide: Statement;
  private readonly selectWindow: Database.Statement<[number, number], string>;
  private readonly selectRow: Database.Statement<[number], { cells: string; big: number }>;
  private readonly selectSide: Database.Statement<[number, number], string>;
  private readonly selectSideRow: Database.Statement<[number], { c: number; v: string }>;
  private readonly selectRange: Database.Statement<
    [number, number],
    { i: number; cells: string; big: number }
  >;

  /** Creates the tables for a result with `columnCount` columns, or adopts tables `view` already filled. */
  constructor(
    spill: SpillDb,
    private readonly columnCount: number,
    private readonly largeBytes: number,
    adopt?: { tables: SpillTables; count: number },
  ) {
    this.db = spill.db;
    if (adopt) {
      this.tables = adopt.tables;
      this.count = adopt.count;
    } else {
      const n = spill.newTable();
      this.tables = { rows: `r${n}`, side: `b${n}` };
      createTables(this.db, this.tables, columnCount);
    }
    const { rows, side } = this.tables;
    const keys = Array.from({ length: columnCount }, (_, c) => `k${c}`);
    const params = ['?', '?', '?', '?', ...keys.map(() => '?')].join(', ');
    this.insertRow = this.db.prepare(
      `INSERT INTO ${rows} (i, cells, big, ft${keys.map((k) => `, ${k}`).join('')}) VALUES (${params})`,
    );
    this.insertSide = this.db.prepare(`INSERT INTO ${side} (i, c, v) VALUES (?, ?, ?)`);
    this.selectWindow = this.db
      .prepare<[number, number], string>(`SELECT cells FROM ${rows} WHERE i > ? AND i <= ? ORDER BY i`)
      .pluck();
    this.selectRow = this.db.prepare(`SELECT cells, big FROM ${rows} WHERE i = ?`);
    this.selectSide = this.db
      .prepare<[number, number], string>(`SELECT v FROM ${side} WHERE i = ? AND c = ?`)
      .pluck();
    this.selectSideRow = this.db.prepare(`SELECT c, v FROM ${side} WHERE i = ?`);
    this.selectRange = this.db.prepare(`SELECT i, cells, big FROM ${rows} WHERE i > ? AND i <= ? ORDER BY i`);
  }

  /** Appends `rows` in one transaction; on failure nothing is stored and the error is thrown. */
  insert(rows: CellValue[][]): void {
    const start = this.count;
    this.db.transaction(() => {
      let i = start;
      for (const row of rows) {
        i++;
        const shown = windowRow(row, this.largeBytes);
        const big = shown !== row;
        const keys: (string | null)[] = new Array<string | null>(this.columnCount);
        for (let c = 0; c < this.columnCount; c++) keys[c] = sortKey(row[c] ?? null);
        this.insertRow.run(i, encodeRow(shown), big ? 1 : 0, filterText(row), ...keys);
        if (big)
          for (let c = 0; c < row.length; c++)
            if (shown[c] !== row[c]) this.insertSide.run(i, c, encodeCell(row[c] ?? null));
      }
    })();
    this.count = start + rows.length;
  }

  /** Window rows [offset, end), stopping once they pass `maxBytes` (at least one row). */
  window(offset: number, end: number, maxBytes: number): CellValue[][] {
    const out: CellValue[][] = [];
    let bytes = 0;
    for (const cells of this.selectWindow.iterate(offset, end)) {
      bytes += cells.length;
      if (out.length > 0 && bytes > maxBytes) break;
      out.push(decodeRow(cells));
    }
    return out;
  }

  /** The full value of one cell. */
  cell(row: number, column: number): CellValue {
    const stored = this.selectRow.get(row + 1);
    if (!stored) return null;
    if (stored.big) {
      const full = this.selectSide.get(row + 1, column);
      if (full !== undefined) return fullValue(decodeCell(full));
    }
    return fullValue(decodeRow(stored.cells)[column] ?? null);
  }

  /** Full rows [offset, end). */
  rows(offset: number, end: number): CellValue[][] {
    const out: CellValue[][] = [];
    for (const { i, cells, big } of this.selectRange.iterate(offset, end)) {
      const row = decodeRow(cells);
      if (big) for (const { c, v } of this.selectSideRow.iterate(i)) row[c] = decodeCell(v);
      out.push(row);
    }
    return out;
  }

  drop(): void {
    this.db.exec(`DROP TABLE IF EXISTS ${this.tables.rows}; DROP TABLE IF EXISTS ${this.tables.side};`);
  }
}

/** Creates a result's row and side tables. */
export function createTables(db: Database.Database, tables: SpillTables, columnCount: number): void {
  const keys = Array.from({ length: columnCount }, (_, c) => `, k${c} TEXT`).join('');
  db.exec(
    `CREATE TABLE ${tables.rows} (i INTEGER PRIMARY KEY, cells TEXT NOT NULL, big INTEGER NOT NULL, ` +
      `ft TEXT NOT NULL, src INTEGER${keys});` +
      `CREATE TABLE ${tables.side} (i INTEGER NOT NULL, c INTEGER NOT NULL, v TEXT NOT NULL, PRIMARY KEY (i, c)) ` +
      'WITHOUT ROWID;',
  );
}
