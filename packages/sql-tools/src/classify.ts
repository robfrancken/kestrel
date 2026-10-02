import type { Classification, SafetyReason, StatementKind } from '@freetable/contracts';

import { significant, tokenize } from './tokenize';
import type { SqlDialect, Token } from './types';

// Placeholder classifier (WP 0.2): classifies by the first keyword, with the destructive checks of spec 02 §2.8.
// For `kind` it errs towards `unknown`, which the safety gate treats as a write. For `destructive` it errs the
// *other* way, which is the dangerous direction: a modifying CTE (`WITH … AS (DELETE …)` or `… AS (UPDATE …)`) is
// classified by its leading keyword, and the inner `DELETE`/`UPDATE` — at paren depth 1, inside the CTE's body — is
// never examined for a missing `WHERE`. `classify('WITH g AS (DELETE FROM t RETURNING *) SELECT * FROM g', …)`
// reports `destructive: false`, even though it empties the table. WP 1.6 and 2.6 must not treat `destructive: false`
// as authoritative until WP 1.4 lands.

const MODIFYING = ['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'REPLACE'];
const DDL = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'COMMENT', 'GRANT', 'REVOKE']);
const WRITES = new Set([
  'INSERT',
  'UPDATE',
  'DELETE',
  'MERGE',
  'REPLACE',
  'COPY',
  'LOAD',
  'VACUUM',
  'ANALYZE',
  'ANALYSE',
  'REINDEX',
  'CLUSTER',
  'REFRESH',
  'LOCK',
]);
const TRANSACTION = new Set(['BEGIN', 'START', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE', 'END', 'ABORT']);
const READS = new Set(['SELECT', 'VALUES', 'TABLE', 'SHOW', 'DESCRIBE', 'DESC']);
const READ_ONLY_SETTINGS = new Set([
  'DEFAULT_TRANSACTION_READ_ONLY',
  'TRANSACTION_READ_ONLY',
  'TX_READ_ONLY',
]);
const OFF_VALUES = new Set(['OFF', 'FALSE', '0', 'NO']);

const result = (kind: StatementKind, reasons: SafetyReason[] = [], returnsRows = false): Classification => ({
  kind,
  destructive: reasons.some((reason) => reason !== 'unknownStatement'),
  reasons,
  returnsRows,
});

const unknown = (): Classification => result('unknown', ['unknownStatement']);

/** The upper-case text of a token, without quotes for strings (`'off'` → `OFF`). */
const valueOf = (token: Token | undefined): string =>
  (token?.type === 'string' ? token.text.slice(1, -1) : (token?.text ?? '')).toUpperCase();

/** True when the statement turns off read-only mode (spec 02 §2.8). */
function disablesReadOnly(tokens: Token[]): boolean {
  const words = tokens.map((token) => token.text.toUpperCase());
  for (let i = 0; i < words.length; i++) {
    if (words[i] === 'READ' && words[i + 1] === 'WRITE') return true;
    const setting = words[i]?.replace(/^@@(SESSION\.|GLOBAL\.)?/, '');
    if (setting && READ_ONLY_SETTINGS.has(setting) && (words[i + 1] === '=' || words[i + 1] === 'TO')) {
      if (OFF_VALUES.has(valueOf(tokens[i + 2]))) return true;
    }
    if (words[i] === 'QUERY_ONLY' && words[i + 1] === '=' && OFF_VALUES.has(valueOf(tokens[i + 2])))
      return true;
  }
  return false;
}

/**
 * The keyword/identifier texts (upper-cased) that sit at paren depth 0 of the statement — i.e. not inside a
 * subquery or a CTE's body. `has('WHERE')` alone would also match a subquery's `WHERE`; this is the depth-0 version
 * (spec 02 §2.8: "`DELETE` or `UPDATE` without `WHERE`" means a `WHERE` of the statement's own, not a nested one).
 */
function wordsAtDepth0(tokens: Token[]): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const token of tokens) {
    if (token.type === 'punctuation' && token.text === '(') depth++;
    else if (token.type === 'punctuation' && token.text === ')') depth = Math.max(0, depth - 1);
    else if (depth === 0 && (token.type === 'keyword' || token.type === 'identifier'))
      out.push(token.text.toUpperCase());
  }
  return out;
}

export function classify(statement: string, dialect: SqlDialect): Classification {
  const tokens = significant(tokenize(statement, dialect));
  const words = tokens
    .filter((token) => token.type === 'keyword' || token.type === 'identifier')
    .map((token) => token.text.toUpperCase());
  const has = (word: string): boolean => words.includes(word);
  const depth0 = wordsAtDepth0(tokens);
  const has0 = (word: string): boolean => depth0.includes(word);
  const first = words[0];
  if (first === undefined) return unknown();
  const returning = has('RETURNING');

  if (READS.has(first)) return first === 'SELECT' && has('INTO') ? unknown() : result('read', [], true);
  if (first === 'WITH') {
    if (!MODIFYING.some(has)) return result('read', [], true);
    // A modifying CTE's own DELETE/UPDATE sits at depth 1 (inside the CTE's parens) and is not examined — see the
    // header comment. But a DELETE/UPDATE that is itself the statement after the CTE (depth 0) is: it is reachable
    // the same way a bare DELETE/UPDATE is below.
    if (has0('DELETE')) return result('write', has0('WHERE') ? [] : ['missingWhere', 'deleteAll'], returning);
    if (has0('UPDATE')) return result('write', has0('WHERE') ? [] : ['missingWhere'], returning);
    return result('write', [], returning);
  }
  if (first === 'EXPLAIN') {
    const executes = (has('ANALYZE') || has('ANALYSE')) && MODIFYING.some(has);
    return result(executes ? 'write' : 'read', [], true);
  }
  if (first === 'PRAGMA') {
    if (!tokens.some((token) => token.text === '=')) return result('read', [], true);
    return result('session', disablesReadOnly(tokens) ? ['disablesReadOnly'] : []);
  }
  if (first === 'SET' || first === 'USE') {
    return result('session', disablesReadOnly(tokens) ? ['disablesReadOnly'] : []);
  }
  if (TRANSACTION.has(first)) {
    return result('transaction', disablesReadOnly(tokens) ? ['disablesReadOnly'] : []);
  }
  if (DDL.has(first)) {
    if (first === 'DROP') return result('ddl', ['drop']);
    if (first === 'TRUNCATE') return result('ddl', ['truncate']);
    if (first === 'ALTER' && has('DROP')) return result('ddl', ['alterDrop']);
    return result('ddl');
  }
  if (WRITES.has(first)) {
    if (first === 'DELETE' && !has0('WHERE'))
      return result('write', ['missingWhere', 'deleteAll'], returning);
    if (first === 'UPDATE' && !has0('WHERE')) return result('write', ['missingWhere'], returning);
    return result('write', [], returning);
  }
  return unknown();
}
