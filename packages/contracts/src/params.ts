import { z } from 'zod';

import { CellValueSchema, type CellValue } from './values';

// WP 4.1 for WP 5.13 (query parameters): `query.run` takes values by key, and the core binds them where the driver
// can (`Dialect.parameterStyle`) or inlines them as literals where it can't. Until 5.13 the core refuses any `params`,
// so SQL that still holds placeholders never runs.

/** The placeholder styles the editor finds: `:name` (also `@name`), `$1`, `?` and `${name}`. */
export const PARAMETER_STYLES = ['colonName', 'dollarNumber', 'questionMark', 'dollarBrace'] as const;
export type ParameterStyle = (typeof PARAMETER_STYLES)[number];

export const QUERY_PARAMS_MAX = 1000;

/**
 * A parameter's key: `:name`, `@name` and `${name}` are keyed `name`; `$3` is keyed `3`; each `?` is keyed by its
 * 1-based position across the submitted text.
 */
export const QUERY_PARAM_KEY_PATTERN = /^(?:[1-9]\d{0,3}|[\p{L}_][\p{L}\p{N}_]{0,63})$/u;

export type QueryParams = Record<string, CellValue>;

export const ParameterStyleSchema = z.enum(PARAMETER_STYLES);

export const QueryParamsSchema = z
  .record(z.string().regex(QUERY_PARAM_KEY_PATTERN), CellValueSchema)
  .refine((params) => Object.keys(params).length <= QUERY_PARAMS_MAX, {
    message: `At most ${QUERY_PARAMS_MAX} parameters`,
  });
