import type { ParameterStyle } from '@suite/contracts';

// Spec 02 §8. WP 1.4 replaces the internals of this package; these types are the frozen API.

export type { ParameterStyle } from '@suite/contracts';

export type SqlDialect =
  | 'postgres'
  | 'mysql'
  | 'mariadb'
  | 'sqlite'
  | 'generic'
  | 'duckdb'
  | 'sqlserver'
  | 'cockroachdb'
  | 'redshift'
  | 'clickhouse';

/** A statement's place in the source text. `end` is exclusive and excludes the delimiter. */
export interface StatementRange {
  start: number;
  end: number;
  text: string;
}

export interface Token {
  type:
    | 'keyword'
    | 'identifier'
    | 'quotedIdentifier'
    | 'string'
    | 'number'
    | 'operator'
    | 'punctuation'
    | 'comment'
    | 'whitespace'
    | 'parameter'
    | 'other';
  text: string;
  start: number;
  end: number;
}

/**
 * One query parameter in SQL text (WP 4.1; WP 5.13 writes `findParameters`, which returns these). `key` is what
 * `query.run`'s `params` uses: `:name`, `@name` and `${name}` give `name`, `$3` gives `3`, and `?` gives its 1-based
 * ordinal across the text. `start` and `end` (exclusive) are offsets in the text, and `text` is the placeholder as
 * written.
 */
export interface FoundParameter {
  key: string;
  style: ParameterStyle;
  start: number;
  end: number;
  text: string;
}
