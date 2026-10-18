import type { GridColumn } from '@suite/grid';

import { parseCellText, type PasteErrorCode } from './paste';
import type { EditColumn, EditStore } from './store';

// Paste as new rows (database 1.x §4.1, §4.5, DATA-15): clipboard lines become staged inserts after a mapping
// preview, so columns can't misalign silently. With a header, clipboard columns map by name; without one, by
// position over the visible columns, leaving out the columns the database fills in (auto-increment, identity,
// generated) when the clipboard is narrower than the grid. Such a column is never pasted by default: its clipboard
// column starts at Skip with a note, and the user may map it. Cells parse like Mod+V (`parseCellText`); rows with
// errors are listed and skipped. More than 10,000 rows are refused before any cell is parsed.

export const MAX_PASTE_ROWS = 10_000;

export interface PasteMapping {
  /** The clipboard column. */
  index: number;
  /** Its header text, with a header. */
  heading: string | null;
  /** EditColumn key; null is Skip. */
  target: string | null;
  /** The column it lines up with by name or position, mapped or not. */
  match: string | null;
  /** It lines up with, or maps to, a column the database fills in: "the database usually fills this in". */
  databaseFills: boolean;
}

export interface PasteRow {
  /** The clipboard line; a short line has fewer cells than the clipboard has columns. */
  cells: string[];
  /** Cells of mapped columns that don't parse; `column` is the EditColumn key. */
  errors: { column: string; code: PasteErrorCode }[];
}

export type PastePlan =
  | { status: 'tooMany'; rows: number }
  | { status: 'empty' }
  | {
      status: 'ready';
      header: boolean;
      columns: PasteMapping[];
      rows: PasteRow[];
      /** Lines missing a mapped cell: those cells are left out of the row's insert (their default). */
      short: number;
      /** The visible columns the plan maps onto, in display order. */
      visible: readonly EditColumn[];
    };

type Ready = Extract<PastePlan, { status: 'ready' }>;

/** The preview's text, localized by its owner (shared code has no catalog). Counts are numbers, so the owner can
 *  pick plural forms and format them. */
export interface PasteRowsLabels {
  /** 'Paste 25 rows into customers'. */
  title(count: number, table: string): string;
  description: string;
  /** 'First row is a header'. */
  header: string;
  clipboardColumn: string;
  column: string;
  skip: string;
  /** A clipboard column without a heading: 'Column 3'. */
  unnamed(position: number): string;
  /** 'The database usually fills id in'. */
  databaseFills(column: string): string;
  preview: string;
  /** Read out with a cell that doesn't parse (it is also marked with an icon). */
  invalid: string;
  /** '2 rows have errors and are skipped:'. */
  errors(count: number): string;
  /** One error: 'Line 4, email: A value is required'. */
  error(line: number, column: string, code: PasteErrorCode): string;
  /** '3 rows are short: their missing cells get the column default'. */
  short(count: number): string;
  /** 'The clipboard has 12,000 rows; paste at most 10,000 at a time'. */
  tooMany(count: number): string;
  empty: string;
  cancel: string;
  /** 'Add 23 rows'. */
  add(count: number): string;
}

/** Filled in by the database on insert: auto-increment and identity columns, and generated (read-only) ones. */
const databaseFills = (column: EditColumn | undefined): boolean =>
  column !== undefined && (column.autoIncrement === true || column.editable === false);

const plainName = (key: string): string => key.replace(/#\d+$/, '');
const sameName = (heading: string, column: EditColumn): boolean => {
  const text = heading.trim().toLowerCase();
  return text === column.name.toLowerCase() || text === plainName(column.key).toLowerCase();
};

/** Plans pasting `matrix` (the parsed clipboard) as new rows over `visible`, the grid's visible EditColumns in
 *  display order. `header` overrides the detection. */
export function planPaste(matrix: string[][], visible: readonly EditColumn[], header?: boolean): PastePlan {
  const first = matrix[0];
  const isHeader =
    header ??
    (first !== undefined &&
      first.length > 0 &&
      first.every((cell) => visible.some((column) => sameName(cell, column))));
  const count = matrix.length - (isHeader ? 1 : 0);
  // Before any cell is parsed: a huge clipboard costs nothing but its count.
  if (count > MAX_PASTE_ROWS) return { status: 'tooMany', rows: count };
  if (count <= 0) return { status: 'empty' };
  const lines = isHeader ? matrix.slice(1) : matrix;
  let width = isHeader ? (first?.length ?? 0) : 0;
  for (const line of lines) width = Math.max(width, line.length);

  const matches: (string | null)[] = [];
  if (isHeader) {
    const used = new Set<string>();
    for (let i = 0; i < width; i++) {
      const heading = first?.[i] ?? '';
      const column = visible.find((c) => !used.has(c.key) && sameName(heading, c));
      if (column) used.add(column.key);
      matches.push(column?.key ?? null);
    }
  } else {
    const order = width < visible.length ? visible.filter((c) => !databaseFills(c)) : visible;
    for (let i = 0; i < width; i++) matches.push(order[i]?.key ?? null);
  }
  const byKey = new Map(visible.map((c) => [c.key, c]));
  const columns = matches.map((match, index): PasteMapping => {
    const fills = match !== null && databaseFills(byKey.get(match));
    return {
      index,
      heading: isHeader ? (first?.[index] ?? '') : null,
      target: fills ? null : match,
      match,
      databaseFills: fills,
    };
  });
  return check({ header: isHeader, columns, lines, visible });
}

/** Re-maps one clipboard column (the preview's select); a column that had `target` goes to Skip. */
export function remap(plan: Ready, index: number, target: string | null): PastePlan {
  const byKey = new Map(plan.visible.map((c) => [c.key, c]));
  const columns = plan.columns.map((mapping): PasteMapping => {
    const next =
      mapping.index === index ? target : target !== null && mapping.target === target ? null : mapping.target;
    const shown = next ?? mapping.match;
    return { ...mapping, target: next, databaseFills: shown !== null && databaseFills(byKey.get(shown)) };
  });
  return check({ header: plan.header, columns, lines: plan.rows.map((r) => r.cells), visible: plan.visible });
}

/** Parses every mapped cell and counts the short lines. */
function check(input: {
  header: boolean;
  columns: PasteMapping[];
  lines: string[][];
  visible: readonly EditColumn[];
}): Ready {
  const byKey = new Map(input.visible.map((c) => [c.key, c]));
  const mapped = input.columns.flatMap((m) => {
    const column = m.target === null ? undefined : byKey.get(m.target);
    return column ? [{ index: m.index, column }] : [];
  });
  let short = 0;
  const rows = input.lines.map((cells): PasteRow => {
    const errors: PasteRow['errors'] = [];
    let missing = false;
    for (const { index, column } of mapped) {
      const text = cells[index];
      if (text === undefined) {
        missing = true;
        continue;
      }
      const parsed = parseCellText(text, column);
      if ('error' in parsed) errors.push({ column: column.key, code: parsed.error });
    }
    if (missing) short++;
    return { cells, errors };
  });
  return {
    status: 'ready',
    header: input.header,
    columns: input.columns,
    rows,
    short,
    visible: input.visible,
  };
}

const mappedColumns = (plan: Ready): PasteMapping[] => plan.columns.filter((m) => m.target !== null);

/** The rows Add stages: no errors, and at least one mapped cell. */
export function addableRows(plan: Ready): PasteRow[] {
  const first = mappedColumns(plan)[0];
  if (!first) return [];
  return plan.rows.filter((row) => row.errors.length === 0 && row.cells[first.index] !== undefined);
}

/** Stages the valid rows through store.paste(), anchored at the first row past the end with the mapped order: every
 *  line becomes an insert, all of them one undo step. */
export function stagePaste(store: EditStore, plan: Ready): { added: number; skipped: number } {
  const skipped = plan.rows.filter((row) => row.errors.length > 0).length;
  const mapped = mappedColumns(plan);
  const rows = addableRows(plan);
  const first = mapped[0]?.target;
  if (!first || rows.length === 0) return { added: 0, skipped };
  // A short line lacks only trailing cells, so the mapped cells it has are a prefix of the mapping.
  const matrix = rows.map((row) => {
    const cells: string[] = [];
    for (const { index } of mapped) {
      const text = row.cells[index];
      if (text === undefined) break;
      cells.push(text);
    }
    return cells;
  });
  const anchor = { row: store.rowCount() + store.snapshot().inserted.length, column: first };
  const { inserted } = store.paste(
    anchor,
    matrix,
    mapped.map((m) => m.target ?? ''),
  );
  return { added: inserted.length, skipped };
}

type Translate = (key: string, params?: Record<string, unknown>, plural?: number) => string;

const format = (n: number): string => new Intl.NumberFormat().format(n);

/** Every preview label from `<prefix>.<key>` in the owner's catalog (counts formatted, and passed for plural forms);
 *  an error's reason is `<prefix>.reason.<code>`. */
export function pasteRowsLabels(t: Translate, prefix: string): PasteRowsLabels {
  const counted = (key: string) => (count: number) => t(`${prefix}.${key}`, { count: format(count) }, count);
  return {
    title: (count, table) => t(`${prefix}.title`, { count: format(count), table }, count),
    description: t(`${prefix}.description`),
    header: t(`${prefix}.header`),
    clipboardColumn: t(`${prefix}.clipboardColumn`),
    column: t(`${prefix}.column`),
    skip: t(`${prefix}.skip`),
    unnamed: (position) => t(`${prefix}.unnamed`, { position: format(position) }),
    databaseFills: (column) => t(`${prefix}.databaseFills`, { column }),
    preview: t(`${prefix}.preview`),
    invalid: t(`${prefix}.invalid`),
    errors: counted('errors'),
    error: (line, column, code) =>
      t(`${prefix}.error`, { line: format(line), column, reason: t(`${prefix}.reason.${code}`) }),
    short: counted('short'),
    tooMany: (count) => t(`${prefix}.tooMany`, { count: format(count), max: format(MAX_PASTE_ROWS) }, count),
    empty: t(`${prefix}.empty`),
    cancel: t(`${prefix}.cancel`),
    add: counted('add'),
  };
}

/** The visible column keys in the order the grid lays them out: pinned columns first. */
export function displayOrder(columns: readonly GridColumn[]): string[] {
  const shown = columns.filter((c) => !c.hidden);
  return [...shown.filter((c) => c.pinned), ...shown.filter((c) => !c.pinned)].map((c) => c.key);
}

/** The grid's visible columns in display order, as the store's columns: what a paste maps onto. */
export function visibleEditColumns(store: EditStore, columns: readonly GridColumn[]): EditColumn[] {
  const byKey = new Map(store.columns().map((c) => [c.key, c]));
  return displayOrder(columns).flatMap((key) => {
    const column = byKey.get(key);
    return column ? [column] : [];
  });
}

/** The clipboard's text for a paste-as-new-rows command; null, after `failed()`, when it can't be read (access
 *  refused, or no clipboard). */
export async function clipboardText(
  clipboard: { readText(): Promise<string> },
  failed: () => void,
): Promise<string | null> {
  try {
    return await clipboard.readText();
  } catch {
    failed();
    return null;
  }
}
