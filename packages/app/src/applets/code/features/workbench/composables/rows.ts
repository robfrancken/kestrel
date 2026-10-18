import type { CellKind, CellValue, CodeValueNode } from '@suite/contracts';

import { childrenOf } from './values';

// View as table (run-code design §6 "Output", CM3): a list whose items are all models, or all arrays with the same
// keys, becomes rows for the grid, one column per attribute or key.

export interface RowsTableData {
  columns: string[];
  rows: CellValue[][];
}

/** One cell: scalars as they are, anything nested as its one-line description. */
function cellOf(node: CodeValueNode, describe: (node: CodeValueNode) => string): CellValue {
  switch (node.type) {
    case 'null':
      return null;
    case 'bool':
      return node.value;
    case 'int': {
      const value = Number(node.value);
      return Number.isSafeInteger(value) ? value : { $t: 'bigint', v: node.value };
    }
    case 'float':
      return node.value;
    case 'string':
      return node.value;
    case 'date':
      return { $t: 'timestamp', v: node.iso, tz: true };
    default:
      return describe(node);
  }
}

/** The keys of an item that can be a row: a model's attributes, an associative array's keys; null otherwise. */
function rowKeys(node: CodeValueNode): string[] | null {
  if (node.type === 'model') return node.attributes.map((entry) => String(entry.key));
  if (node.type === 'array' && !node.list) return node.items.map((entry) => String(entry.key));
  return null;
}

const fallback = (node: CodeValueNode): string => node.type;

/** The items of a list node; [] for anything else. */
function listItems(node: CodeValueNode): CodeValueNode[] {
  return node.type === 'collection' || (node.type === 'array' && node.list)
    ? node.items.map((entry) => entry.value)
    : [];
}

/**
 * The columns View as table would show, or null when the node isn't a list whose items are all models or all arrays
 * with the same keys. Builds no rows, so the tree can ask for every node it shows.
 */
export function tableColumns(node: CodeValueNode): string[] | null {
  const items = listItems(node);
  const first = items[0];
  if (!first) return null;
  const kind = first.type;
  if (kind !== 'model' && kind !== 'array') return null;
  const columns: string[] = [];
  const seen = new Set<string>();
  const sameKeys = rowKeys(first)?.join('\u0000');
  for (const item of items) {
    const keys = rowKeys(item);
    if (item.type !== kind || keys === null) return null;
    // Arrays must have the same keys; models of one query may differ (a select), so their columns are the union.
    if (kind === 'array' && keys.join('\u0000') !== sameKeys) return null;
    for (const key of keys)
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
  }
  return columns;
}

/** Rows for View as table, or null when the node isn't a list of uniform rows (Review Focus 5). */
export function tableFromNode(
  node: CodeValueNode,
  describe: (node: CodeValueNode) => string = fallback,
): RowsTableData | null {
  const columns = tableColumns(node);
  if (columns === null) return null;
  const items = listItems(node);
  const rows = items.map((item) => {
    const values = new Map((childrenOf(item) ?? []).map((child) => [child.key, child.node]));
    return columns.map((column) => {
      const value = values.get(column);
      return value === undefined ? null : cellOf(value, describe);
    });
  });
  return { columns, rows };
}

/** The grid kind of a column, from its first value that isn't null. */
export function columnKind(rows: readonly CellValue[][], index: number): CellKind {
  const value = rows.find((row) => row[index] !== null && row[index] !== undefined)?.[index];
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (value !== null && typeof value === 'object' && '$t' in value) {
    if (value.$t === 'bigint') return 'bigint';
    if (value.$t === 'timestamp') return 'timestamp';
  }
  return 'text';
}
