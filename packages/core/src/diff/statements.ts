import type { ObjectKind, ObjectRef } from '@suite/contracts';
import { classify, splitStatements, tokenize, type SqlDialect, type Token } from '@suite/sql-tools';

import { stripDefiner } from './engines/mysql';
import { names } from './tokens';

// Statement text (WP 5.12 §2.4, §3, review of #189): what DDL read from a server may contribute to a script, and the
// script's text, which splits back into exactly its statements so "Open in query tab, Run all" sends what Apply sends.

/** The words that name each kind after CREATE, COMMENT ON and ALTER. */
const KIND_WORDS: Partial<Record<ObjectKind, readonly string[]>> = {
  view: ['VIEW'],
  materializedView: ['MATERIALIZED', 'VIEW'],
  function: ['FUNCTION'],
  procedure: ['PROCEDURE'],
  trigger: ['TRIGGER'],
  sequence: ['SEQUENCE'],
  type: ['TYPE'],
};

/** What may stand between CREATE and the kind (MySQL's view options; a definer is removed before reading). */
const CREATE_OPTIONS = new Set([
  'OR',
  'REPLACE',
  'RECURSIVE',
  'CONSTRAINT',
  'ALGORITHM',
  '=',
  'UNDEFINED',
  'MERGE',
  'TEMPTABLE',
  'SQL',
  'SECURITY',
  'DEFINER',
  'INVOKER',
]);

/** A statement's tokens without whitespace and comments, read word by word. */
class Words {
  private at = 0;
  private readonly tokens: Token[];

  constructor(sql: string, dialect: SqlDialect) {
    this.tokens = tokenize(sql, dialect).filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  }

  /** The next word, upper-cased, without taking it. */
  peek(): string {
    return this.tokens[this.at]?.text.toUpperCase() ?? '';
  }

  /** Takes the next words when they are exactly `words`. */
  take(...words: readonly string[]): boolean {
    if (!words.every((word, i) => this.tokens[this.at + i]?.text.toUpperCase() === word)) return false;
    this.at += words.length;
    return true;
  }

  skipWhile(test: (word: string) => boolean): void {
    while (this.at < this.tokens.length && test(this.peek())) this.at++;
  }

  /** A possibly qualified name (`a`, `s.a`, `"s"."a"`), as its parts' tokens. */
  name(): Token[] {
    const parts: Token[] = [];
    for (;;) {
      const token = this.tokens[this.at];
      if (!token || !['identifier', 'quotedIdentifier', 'keyword'].includes(token.type)) return parts;
      parts.push(token);
      this.at++;
      if (this.tokens[this.at]?.text !== '.') return parts;
      this.at++;
    }
  }
}

/** Whether `parts` ends with the object's name, with `trailing` parts after it (a view's column). */
const endsWith = (parts: Token[], own: ObjectRef, trailing = 0): boolean => {
  const part = parts[parts.length - 1 - trailing];
  return part !== undefined && names(part, own.name);
};

/** The first statement: CREATE of the object's own kind and name, and nothing else. */
function createsOwn(sql: string, dialect: SqlDialect, own: ObjectRef, kind: readonly string[]): boolean {
  const words = new Words(stripDefiner(sql), dialect);
  if (!words.take('CREATE')) return false;
  words.skipWhile((word) => CREATE_OPTIONS.has(word));
  if (!words.take(...kind)) return false;
  words.take('IF', 'NOT', 'EXISTS');
  if (!endsWith(words.name(), own)) return false;
  return own.kind !== 'type' || words.take('AS', 'ENUM');
}

/** A later statement: COMMENT ON or a non-destructive ALTER of the object itself (a view's columns included). */
function altersOwn(sql: string, dialect: SqlDialect, own: ObjectRef, kind: readonly string[]): boolean {
  const words = new Words(sql, dialect);
  const view = own.kind === 'view' || own.kind === 'materializedView';
  if (words.take('COMMENT', 'ON')) {
    if (view && words.take('COLUMN')) return endsWith(words.name(), own, 1) && words.take('IS');
    return words.take(...kind) && endsWith(words.name(), own);
  }
  if (!words.take('ALTER') || classify(sql, dialect).destructive) return false;
  // A trigger is enabled or disabled through its table: ALTER TABLE t DISABLE TRIGGER name.
  if (own.kind === 'trigger' && words.take('TABLE')) {
    words.name();
    if (!words.take('ENABLE') && !words.take('DISABLE')) return false;
    words.skipWhile((word) => word === 'ALWAYS' || word === 'REPLICA');
    return words.take('TRIGGER') && endsWith(words.name(), own) && words.peek() === '';
  }
  return words.take(...kind) && endsWith(words.name(), own);
}

/**
 * The statements of DDL read from a server for `own`, or null when they are anything but one CREATE of that object's
 * kind and name followed only by COMMENT ON or a non-destructive ALTER of the same object: a hostile or odd server can
 * slip neither a DROP nor a CREATE ROLE into a view's definition.
 */
export function sourceStatements(ddl: string, dialect: SqlDialect, own: ObjectRef): string[] | null {
  const kind = KIND_WORDS[own.kind];
  if (kind === undefined) return null;
  const pieces = splitStatements(ddl, dialect)
    .map((piece) => piece.text.trim())
    .filter((text) => text.length > 0);
  const [first, ...rest] = pieces;
  if (first === undefined || !createsOwn(first, dialect, own, kind)) return null;
  return rest.every((sql) => altersOwn(sql, dialect, own, kind)) ? pieces : null;
}

/** Whether a statement ends inside a line comment, so its `;` needs a line of its own. */
function endsInLineComment(sql: string, dialect: SqlDialect): boolean {
  const last = tokenize(sql, dialect)
    .filter((t) => t.type !== 'whitespace')
    .at(-1);
  return last?.type === 'comment' && !last.text.startsWith('/*');
}

/** A statement closed by its `;`, on a line of its own after a line comment. */
const closed = (sql: string, dialect: SqlDialect): string =>
  endsInLineComment(sql, dialect) ? `${sql}\n;` : `${sql};`;

/** The statements, each closed by `;`. */
export const scriptText = (statements: readonly string[], dialect: SqlDialect): string =>
  statements.length === 0 ? '' : statements.map((sql) => closed(sql, dialect)).join('\n\n') + '\n';

/** Whether a statement is exactly one statement to the splitter, as the gate will see it. */
export const isOneStatement = (sql: string, dialect: SqlDialect): boolean =>
  splitStatements(sql, dialect).length === 1;

/**
 * Whether a statement ends outside every string, quoted name, comment and dollar quote: closed by its `;`, the next
 * statement stays a statement of its own instead of being swallowed into an unterminated token.
 */
export function closesCleanly(sql: string, dialect: SqlDialect): boolean {
  const pieces = splitStatements(`${closed(sql, dialect)}\nSELECT 1`, dialect);
  return pieces.length === 2 && pieces[1]?.text.trim() === 'SELECT 1';
}
