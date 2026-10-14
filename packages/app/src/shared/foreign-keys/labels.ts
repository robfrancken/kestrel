// The picker's text (03 §11), localized by its owner like the grid's (`shared/grid/labels.ts`): every key of
// ForeignKeyPickerLabels, read from `<prefix>.<key>` in the owner's catalog. Placeholders the picker fills itself
// (`{table}`, `{column}`) pass through.

export interface ForeignKeyPickerLabels {
  /** The list's accessible name: 'Rows of {table}'. */
  name: string;
  /** The input's accessible name and placeholder: 'Search {table}'. */
  search: string;
  nullItem: string;
  noRows: string;
  loading: string;
  /** '{table} · shown by {column}'. */
  footer: string;
  /** '{table} · keys only'. */
  footerKeysOnly: string;
  shownBy: string;
  keysOnly: string;
  /** A search that timed out: 'Searching {table} is slow: type a key instead'. */
  slow: string;
  /** Above a failed search's message: "Couldn't search {table}". */
  failed: string;
}

const KEYS: Record<keyof ForeignKeyPickerLabels, true> = {
  name: true,
  search: true,
  nullItem: true,
  noRows: true,
  loading: true,
  footer: true,
  footerKeysOnly: true,
  shownBy: true,
  keysOnly: true,
  slow: true,
  failed: true,
};

type Translate = (key: string, params?: Record<string, unknown>) => string;

/** Every picker label from `<prefix>.<key>`. */
export function foreignKeyLabels(t: Translate, prefix: string): ForeignKeyPickerLabels {
  const params = { table: '{table}', column: '{column}' };
  const labels = {} as Record<keyof ForeignKeyPickerLabels, string>;
  for (const key of Object.keys(KEYS) as (keyof ForeignKeyPickerLabels)[])
    labels[key] = t(`${prefix}.${key}`, params);
  return labels;
}

/** Fills `{name}` placeholders. */
export const fill = (template: string, params: Record<string, string>): string =>
  template.replace(/\{(\w+)\}/g, (match, name: string) => params[name] ?? match);
