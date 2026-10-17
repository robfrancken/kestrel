import type { StatementKind } from '@suite/contracts';

import { classify } from './classify';
import { splitStatements } from './split';
import { significant, tokenize } from './tokenize';
import type { SqlDialect, StatementRange } from './types';

// The startup SQL rule (spec 10.5 §7.3), shared by the connection form, `connections.save` validation and the gate:
// startup statements may read or change session settings, nothing else.

export const STARTUP_SQL_MAX_STATEMENTS = 20;
/** Mirrors `STARTUP_SQL_MAX_LENGTH` in `@suite/contracts`. */
const MAX_LENGTH = 10_000;

export type StartupProblemReason =
  'tooLong' | 'tooManyStatements' | 'notAllowed' | 'disablesReadOnly' | 'changesServer' | 'switchesDatabase';

export interface StartupProblem {
  /** 1-based; null for a problem with the whole text. */
  statement: number | null;
  reason: StartupProblemReason;
  /** The statement's classified kind; null for a whole-text problem. */
  kind: StatementKind | null;
}

/** MySQL and MariaDB words that make a SET change the server instead of the session. */
const SERVER_SCOPES = new Set(['GLOBAL', 'PERSIST', 'PERSIST_ONLY']);

const isMySql = (dialect: SqlDialect): boolean => dialect === 'mysql' || dialect === 'mariadb';

/** The words of a statement: no comments, no MySQL executable-comment markers, uppercased. Strings and quoted names
 *  keep their type, except MySQL backtick names: SET accepts them for variable names and scopes, so they count as
 *  words (backticks stripped, a doubled backtick unescaped). */
function words(sql: string, dialect: SqlDialect): { text: string; word: boolean }[] {
  return significant(tokenize(sql, dialect))
    .filter(
      (token) =>
        !(
          token.type === 'other' &&
          (token.text.startsWith('/*!') || token.text.startsWith('/*M!') || token.text === '*/')
        ),
    )
    .map((token) => {
      if (isMySql(dialect) && token.type === 'quotedIdentifier' && token.text.startsWith('`'))
        return { text: token.text.slice(1, -1).replaceAll('``', '`').toUpperCase(), word: true };
      return {
        text: token.text.toUpperCase(),
        word: token.type !== 'string' && token.type !== 'quotedIdentifier',
      };
    });
}

/** Refusals on top of the classifier: it calls `USE`, `SET GLOBAL` and `SET autocommit` (which leaves every session
 *  inside a transaction) session statements; SQLite's `ATTACH` and
 *  `load_extension` are `unknown` today, checked again here so a classifier change can't let them through. */
function engineRefusal(sql: string, dialect: SqlDialect): StartupProblemReason | null {
  const list = words(sql, dialect).filter((token) => token.word);
  const first = list[0]?.text;
  if (isMySql(dialect)) {
    if (first === 'USE') return 'switchesDatabase';
    if (first === 'SET') {
      const server = list.some(
        (token) => SERVER_SCOPES.has(token.text) || /^@@(GLOBAL|PERSIST|PERSIST_ONLY)\b/.test(token.text),
      );
      // `@@global.x` lexes as one identifier token, so the marker is a prefix test.
      if (server) return 'changesServer';
      // Every assignment is refused, 0 or 1. `@@session.autocommit` is one token; `@autocommit` (a user variable) is not.
      if (
        list.some(
          (token) => token.text === 'AUTOCOMMIT' || /^@@((SESSION|LOCAL)\.)?AUTOCOMMIT$/.test(token.text),
        )
      )
        return 'notAllowed';
    }
  }
  if (dialect === 'sqlite') {
    if (first === 'ATTACH') return 'notAllowed';
    // `load_extension(...)` loads native code; the classifier sees only a SELECT.
    if (list.some((token, at) => token.text === 'LOAD_EXTENSION' && list[at + 1]?.text === '('))
      return 'notAllowed';
  }
  return null;
}

/** The statements startup SQL runs: the text split by the dialect, empty and comment-only pieces dropped. The form's
 *  summary and the mock count these, so their numbers match the rule's. */
export const startupStatements = (sql: string, dialect: SqlDialect): StatementRange[] =>
  splitStatements(sql, dialect).filter((range) => significant(tokenize(range.text, dialect)).length > 0);

export function startupProblems(sql: string, dialect: SqlDialect): StartupProblem[] {
  const problems: StartupProblem[] = [];
  const statements = startupStatements(sql, dialect);
  if (sql.length > MAX_LENGTH) problems.push({ statement: null, reason: 'tooLong', kind: null });
  if (statements.length > STARTUP_SQL_MAX_STATEMENTS)
    problems.push({ statement: null, reason: 'tooManyStatements', kind: null });
  statements.forEach((range, at) => {
    const { kind, reasons } = classify(range.text, dialect);
    // Read-only can't be turned off; an engine refusal outranks the generic one. Read or session kinds that
    // aren't destructive pass (a destructive one carries `disablesReadOnly`, the only reason a session can have).
    const reason: StartupProblemReason | null = reasons.includes('disablesReadOnly')
      ? 'disablesReadOnly'
      : (engineRefusal(range.text, dialect) ?? (kind !== 'read' && kind !== 'session' ? 'notAllowed' : null));
    if (reason) problems.push({ statement: at + 1, reason, kind });
  });
  return problems;
}
