import type { Classification, SafetyReason, StatementKind } from '@freetable/contracts';

import { significant, tokenize } from './tokenize';
import type { SqlDialect, Token } from './types';

// Placeholder classifier (WP 0.2): classifies by the first keyword, with the destructive checks of spec 02 §2.8.
// It errs towards `unknown`, which the safety gate treats as a write. WP 1.4 replaces it with the full table.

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

export function classify(statement: string, dialect: SqlDialect): Classification {
  const tokens = significant(tokenize(statement, dialect));
  const words = tokens
    .filter((token) => token.type === 'keyword' || token.type === 'identifier')
    .map((token) => token.text.toUpperCase());
  const has = (word: string): boolean => words.includes(word);
  const first = words[0];
  if (first === undefined) return unknown();
  const returning = has('RETURNING');

  if (READS.has(first)) return first === 'SELECT' && has('INTO') ? unknown() : result('read', [], true);
  if (first === 'WITH')
    return MODIFYING.some(has) ? result('write', [], returning) : result('read', [], true);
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
    if (first === 'DELETE' && !has('WHERE')) return result('write', ['missingWhere', 'deleteAll'], returning);
    if (first === 'UPDATE' && !has('WHERE')) return result('write', ['missingWhere'], returning);
    return result('write', [], returning);
  }
  return unknown();
}
