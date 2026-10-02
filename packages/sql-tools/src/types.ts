// Spec 02 §8. WP 1.4 replaces the internals of this package; these types are the frozen API.

export type SqlDialect = 'postgres' | 'mysql' | 'mariadb' | 'sqlite' | 'generic';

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
