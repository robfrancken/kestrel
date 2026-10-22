import {
  SECRET_NAME_PATTERN,
  suiteError,
  type CellValue,
  type ParameterStyle,
  type QueryParams,
} from '@suite/contracts';

import { tokenize } from '../tokenize';
import type { FoundParameter, SqlDialect } from '../types';
import { findParameters } from './find';

// The values a run's parameters use (WP 5.13, plan §2.5 and §2.7): what the core binds, what its confirmation token
// covers and what history keeps. Shared by the core and the mock, so both refuse and record the same way.

/** A history value longer than this (text, json or base64) is kept as a `large` preview. */
export const HISTORY_PARAM_VALUE_MAX = 4096;
const HISTORY_PREVIEW = 200;

/** A value that can't be bound: a row window's preview of a large value, or binary cut to its first bytes. */
const unbindable = (value: CellValue): boolean =>
  typeof value === 'object' &&
  value !== null &&
  (value.$t === 'large' || (value.$t === 'binary' && value.hex.length < value.size * 2));

/**
 * The values `found` uses, by key; keys the text doesn't use are left out. INVALID_INPUT `missingParameter` for a key
 * without a value (null is a value), and `unbindableValue` for one that can't be bound, both with `data.key`.
 */
export function usedParameters(found: readonly FoundParameter[], params: QueryParams): QueryParams {
  const used: QueryParams = {};
  for (const { key, text } of found) {
    if (Object.hasOwn(used, key)) continue;
    if (!Object.hasOwn(params, key))
      throw suiteError('INVALID_INPUT', `No value for the parameter ${text}`, {
        data: { reason: 'missingParameter', key },
      });
    const value = params[key] as CellValue;
    if (unbindable(value))
      throw suiteError('INVALID_INPUT', `The value of ${text} is only a preview and can't be sent`, {
        hint: 'Fetch the whole value first, or type it in.',
        data: { reason: 'unbindableValue', key },
      });
    used[key] = value;
  }
  return used;
}

/** A value as history keeps it: long text, json or binary as a `large` preview. */
function forHistory(value: CellValue): CellValue {
  if (typeof value === 'string')
    return value.length > HISTORY_PARAM_VALUE_MAX
      ? { $t: 'large', kind: 'text', size: value.length, preview: value.slice(0, HISTORY_PREVIEW) }
      : value;
  if (value === null || typeof value !== 'object') return value;
  if (value.$t === 'json' && value.v.length > HISTORY_PARAM_VALUE_MAX)
    return { $t: 'large', kind: 'json', size: value.v.length, preview: value.v.slice(0, HISTORY_PREVIEW) };
  if (value.$t === 'bytes' && value.base64.length > HISTORY_PARAM_VALUE_MAX) {
    const padding = value.base64.endsWith('==') ? 2 : value.base64.endsWith('=') ? 1 : 0;
    return { $t: 'large', kind: 'binary', size: (value.base64.length / 4) * 3 - padding, preview: '' };
  }
  return value;
}

/**
 * The parameters history keeps: a secret-looking key (SECRET_NAME_PATTERN) keeps `'[redacted]'`, and a value over
 * HISTORY_PARAM_VALUE_MAX characters a 200-character preview.
 */
export function historyParameters(used: QueryParams): QueryParams {
  return Object.fromEntries(
    Object.entries(used).map(([key, value]) => [
      key,
      SECRET_NAME_PATTERN.test(key) ? '[redacted]' : forHistory(value),
    ]),
  );
}

/**
 * The values and the parameter styles in one text, in key and style order, for a confirmation token to cover; '' when
 * there are no values. The styles decide which placeholder takes which value (`SELECT $1, ?`), so they are covered too.
 */
export function parametersKey(used: QueryParams, styles: readonly ParameterStyle[]): string {
  const keys = Object.keys(used).sort();
  if (keys.length === 0) return '';
  return JSON.stringify([[...styles].sort(), keys.map((key) => [key, used[key]])]);
}

const unreported = (text: string) =>
  suiteError(
    'INVALID_INPUT',
    `${text} would be read as a placeholder, but it isn't one of the statement's parameters`,
    {
      hint: 'Turn its parameter style on in the settings, or take it out of the statement.',
      data: { reason: 'unreportedPlaceholder', text },
    },
  );

/**
 * The parameters of `sql` in `styles`, and the values they use (usedParameters). Refuses, with INVALID_INPUT
 * `unreportedPlaceholder` and `data.text`, anything else a driver could read as a placeholder, as it would take one of
 * the values: a parameter of a style that is off, or a placeholder token whose key doesn't fit (`$01`, `?0`). The
 * jsonb `?` operator isn't one.
 */
export function parametersFor(
  sql: string,
  dialect: SqlDialect,
  styles: readonly ParameterStyle[],
  params: QueryParams,
): { found: FoundParameter[]; used: QueryParams } {
  const found = findParameters(sql, dialect, styles);
  const every = findParameters(sql, dialect);
  const reported = new Set(found.map((parameter) => parameter.start));
  const off = every.find((parameter) => !reported.has(parameter.start));
  if (off) throw unreported(off.text);
  // What the lexer reads as a placeholder but the finder doesn't key; a bare `?` left out is the jsonb operator.
  const keyed = new Set(every.map((parameter) => parameter.start));
  const stray = tokenize(sql, dialect).find(
    (token) => token.type === 'parameter' && token.text !== '?' && !keyed.has(token.start),
  );
  if (stray) throw unreported(stray.text);
  return { found, used: usedParameters(found, params) };
}
