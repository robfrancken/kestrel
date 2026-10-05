import type { CellValue } from '@suite/contracts';

import { rowMemory, rowSize } from './size';
import { fullValue, windowRow } from './values';

/** Rows held in memory with their full values, and their approximate heap size. */
export class MemoryTier {
  readonly all: CellValue[][] = [];
  bytes = 0;

  constructor(private readonly largeBytes: number) {}

  append(rows: CellValue[][]): void {
    for (const row of rows) {
      this.all.push(row);
      this.bytes += rowMemory(row);
    }
  }

  get count(): number {
    return this.all.length;
  }

  /** Window rows [offset, end), stopping once they pass `maxBytes` (at least one row). */
  window(offset: number, end: number, maxBytes: number): CellValue[][] {
    const out: CellValue[][] = [];
    let bytes = 0;
    for (let i = offset; i < Math.min(end, this.all.length); i++) {
      const row = windowRow(this.all[i] ?? [], this.largeBytes);
      bytes += rowSize(row);
      if (out.length > 0 && bytes > maxBytes) break;
      out.push(row);
    }
    return out;
  }

  cell(row: number, column: number): CellValue {
    return fullValue(this.all[row]?.[column] ?? null);
  }

  /** Full rows [offset, end). */
  rows(offset: number, end: number): CellValue[][] {
    return this.all.slice(offset, end);
  }
}
