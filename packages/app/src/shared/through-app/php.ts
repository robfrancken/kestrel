import type { CellValue } from '@suite/contracts';

// Workflows #3 and #4 (suite principles §5.3): the PHP a scratchpad gets for a row ("Open this row as a model") or a
// staged change ("Fix this through the app"). Names and values only ever go in as PHP string literals written the way
// var_export writes them, never spliced into code: a quote, a backslash, `?>` or `${…}` stays text. The model class is
// the one exception, and it is built from the table name's letters and digits only.

const INDENT = '    ';
/** PHP_INT_MAX; PHP_INT_MIN has no literal (`-9223372036854775808` reads as a float). */
const INT64_MAX = 9223372036854775807n;
const bigAbs = (digits: string): bigint => BigInt(digits.replace(/^-/, ''));

/** A PHP single-quoted string literal with var_export's escaping: `\` and `'` escaped, NUL spliced in as "\0". */
export function phpString(text: string): string {
  return text
    .split('\0')
    .map((part) => `'${part.replace(/[\\']/g, '\\$&')}'`)
    .join(' . "\\0" . ');
}

/** A cell as a PHP literal; null for a value no literal carries whole (binary, or cut off for display). */
export function phpValue(value: CellValue): string | null {
  if (value === null) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (Number.isNaN(value)) return 'NAN';
    if (!Number.isFinite(value)) return value > 0 ? 'INF' : '-INF';
    return String(value);
  }
  if (typeof value === 'string') return phpString(value);
  switch (value.$t) {
    // An int when it fits, so a key compares as one, not as text (MySQL compares a number with text as doubles). No
    // leading zero: PHP reads 017 as octal.
    case 'bigint':
      return /^-?(0|[1-9]\d*)$/.test(value.v) && bigAbs(value.v) <= INT64_MAX ? value.v : phpString(value.v);
    case 'binary':
    case 'bytes':
    case 'large':
      return null;
    case 'array': {
      const items = value.v.map(phpValue);
      return items.some((item) => item === null) ? null : `[${items.join(', ')}]`;
    }
    default:
      return phpString(value.v);
  }
}

/** One English word's singular, as far as Laravel's own guesses go for table names. */
function singular(word: string): string {
  if (/ies$/i.test(word)) return word.slice(0, -3) + 'y';
  if (/(ss|sh|ch|x|z|us)es$/i.test(word)) return word.slice(0, -2);
  if (/(ss|us)$/i.test(word)) return word;
  return word.replace(/s$/i, '');
}

/**
 * The Eloquent model a table most likely has, as Laravel names models: the singular in StudlyCase under App\Models
 * (`order_items` → `\App\Models\OrderItem`). Only the name's ASCII letters and digits make it in; null when they don't
 * make a class name.
 */
export function modelClass(table: string): string | null {
  const words = table.split(/[^A-Za-z0-9]+/).filter((word) => word !== '');
  const last = words.pop();
  if (last === undefined) return null;
  const name = [...words, singular(last)]
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join('');
  return /^[A-Za-z][A-Za-z0-9]*$/.test(name) ? `\\App\\Models\\${name}` : null;
}

/**
 * Whether Laravel takes a column name as it is: it reads `->` as a JSON path (`meta->role` writes into `meta`), `.` as a
 * table prefix and ` as ` as an alias.
 */
export const plainColumn = (name: string): boolean => !/->|\.| as /i.test(name);

/**
 * Whether a value comes through the model's casts as it is: an `array` or `json` cast encodes JSON again, and a date cast
 * drops a time zone's offset and microseconds.
 */
export const castSafe = (value: CellValue): boolean =>
  !(
    typeof value === 'object' &&
    value !== null &&
    (value.$t === 'json' || (value.$t === 'timestamp' && value.tz))
  );

/** A line comment that stays one line and can't end the PHP block. */
export function phpComment(text: string): string {
  return `// ${text.replace(/[\r\n]+/g, ' ').replaceAll('?>', '? >')}`;
}

/** Each column and its literal; null when a value has none, or Laravel wouldn't read a column name as it is. */
function pairs(cells: Record<string, CellValue>): [string, string][] | null {
  const out: [string, string][] = [];
  for (const [column, value] of Object.entries(cells)) {
    const literal = phpValue(value);
    if (literal === null || !plainColumn(column)) return null;
    out.push([phpString(column), literal]);
  }
  return out.length > 0 ? out : null;
}

const lines = (comments: readonly string[], code: string[]): string =>
  [...comments.map(phpComment), ...code, ''].join('\n');

/** Workflow #3: the row loaded through its model, by every key column. Null when the key or the model can't be written. */
export function inspectRowCode(
  table: string,
  key: Record<string, CellValue>,
  comments: readonly string[],
): string | null {
  const model = modelClass(table);
  const where = pairs(key);
  if (model === null || where === null) return null;
  return lines(comments, [
    `${model}::query()`,
    ...where.map(([column, value]) => `${INDENT}->where(${column}, ${value})`),
    `${INDENT}->firstOrFail();`,
  ]);
}

/**
 * Workflow #4: the change applied to each row `where` matches, one model at a time (forceFill, then save), so the
 * model's mutators, events and observers run as they do in the app. Null when a value or the model can't be written,
 * or a value would change on its way through the model's casts.
 */
export function fixThroughAppCode(
  table: string,
  where: string,
  changes: Record<string, CellValue>,
  comments: readonly string[],
): string | null {
  const model = modelClass(table);
  const set = Object.values(changes).every(castSafe) ? pairs(changes) : null;
  if (model === null || set === null) return null;
  return lines(comments, [
    `${model}::query()`,
    `${INDENT}->whereRaw(${phpString(where)})`,
    `${INDENT}->get()`,
    `${INDENT}->each(function ($model) {`,
    `${INDENT}${INDENT}$model->forceFill([`,
    ...set.map(([column, value]) => `${INDENT.repeat(3)}${column} => ${value},`),
    `${INDENT}${INDENT}])->save();`,
    `${INDENT}});`,
  ]);
}
