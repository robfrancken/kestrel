// The `[[package]]` tables of a TOML lockfile (poetry.lock, Cargo.lock), for the inventory (WP 16.10): each table's
// string, boolean and one-line string-array values, and its `[package.<name>]` subtables'. Not a TOML parser: other
// values (multi-line arrays and strings, inline tables, numbers) are skipped, and other tables ignored. Lockfile
// writers keep these fields to that simple form.

export type TomlValue = string | boolean | string[];
export interface TomlPackage {
  fields: Record<string, TomlValue>;
  /** `[package.source]` and the like, by name. */
  tables: Record<string, Record<string, TomlValue>>;
}

const KEY_VALUE = /^([A-Za-z0-9_-]+)\s*=\s*(.*)$/;
/** A longer line holds no field the inventory reads, and is skipped before any pattern sees it. */
const LINE_MAX = 4096;
const BASIC = /^"((?:[^"\\]|\\.)*)"$/;
const LITERAL = /^'([^']*)'$/;

function stringOf(text: string): string | null {
  const basic = BASIC.exec(text);
  if (basic) return (basic[1] ?? '').replace(/\\(["\\])/g, '$1');
  const literal = LITERAL.exec(text);
  return literal ? (literal[1] ?? '') : null;
}

function valueOf(text: string): TomlValue | null {
  const value = text.replace(/\s+#[^"']*$/, '').trim();
  if (value === 'true' || value === 'false') return value === 'true';
  const array = /^\[(.*)\]$/.exec(value);
  if (array) {
    const items = (array[1] ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== '');
    const strings = items.map(stringOf);
    return strings.every((item): item is string => item !== null) ? strings : null;
  }
  return stringOf(value);
}

/** Every `[[package]]` table, in order; at most `max`. */
export function tomlPackages(text: string, max: number): TomlPackage[] {
  const packages: TomlPackage[] = [];
  let current: TomlPackage | null = null;
  let table: Record<string, TomlValue> | null = null;
  let skipping: string | null = null;
  for (const raw of text.split('\n')) {
    // Inside a multi-line array or string: skip to its end.
    if (skipping !== null) {
      if (raw.includes(skipping)) skipping = null;
      continue;
    }
    const line = raw.length > LINE_MAX ? '' : raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line === '[[package]]') {
      if (packages.length >= max) break;
      current = { fields: {}, tables: {} };
      packages.push(current);
      table = current.fields;
      continue;
    }
    const header = /^\[([A-Za-z0-9_.-]+)\]$/.exec(line);
    if (header || line.startsWith('[')) {
      const sub = header?.[1]?.startsWith('package.') ? header[1].slice('package.'.length) : null;
      table = current && sub !== null && !sub.includes('.') ? (current.tables[sub] ??= {}) : null;
      continue;
    }
    const pair = KEY_VALUE.exec(line);
    if (!pair) continue;
    const text = pair[2] ?? '';
    if (text.startsWith('"""') || text.startsWith("'''")) {
      if (text.length < 6 || !text.endsWith(text.slice(0, 3))) skipping = text.slice(0, 3);
      continue;
    }
    if (text.startsWith('[') && !text.includes(']')) {
      skipping = ']';
      continue;
    }
    const value = valueOf(text);
    if (table && value !== null) table[pair[1] ?? ''] = value;
  }
  return packages;
}

export const tomlString = (value: TomlValue | undefined): string | null =>
  typeof value === 'string' ? value : null;
