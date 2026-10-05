import type { CellValue } from '@suite/contracts';

import { rowMemory } from './size';

/** Rows held in memory, with their approximate heap size. */
export class MemoryTier {
  readonly rows: CellValue[][] = [];
  bytes = 0;

  append(rows: CellValue[][]): void {
    for (const row of rows) {
      this.rows.push(row);
      this.bytes += rowMemory(row);
    }
  }

  get count(): number {
    return this.rows.length;
  }

  slice(offset: number, end: number): CellValue[][] {
    return this.rows.slice(offset, end);
  }

  row(index: number): CellValue[] | undefined {
    return this.rows[index];
  }
}
