import {
  suiteError,
  toPlainSuiteError,
  type EnvironmentTag,
  type SuiteError,
  type SafeModeLevel,
  type SafetyOrigin,
  type StatementSummary,
} from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';

// The safety gate's rules (spec 01 §4.5): what a level does with a set of classified statements from an origin.

export type Decision = 'allow' | 'confirm' | { reject: SuiteError };

const isRead = (s: StatementSummary): boolean =>
  s.classification.kind === 'read' && !s.classification.reasons.includes('disablesReadOnly');

/**
 * The placeholder classifier (WP 0.2, until WP 1.4) doesn't look inside a modifying CTE, so `WITH … AS (DELETE …)`
 * can come back `destructive: false`. Until then the gate treats any write that starts with WITH as destructive.
 */
function modifyingCte(s: StatementSummary): boolean {
  if (s.classification.kind !== 'write') return false;
  const first = tokenize(s.sql, 'generic').find((t) => t.type !== 'whitespace' && t.type !== 'comment');
  return first?.text.toUpperCase() === 'WITH';
}

const isDestructive = (s: StatementSummary): boolean => s.classification.destructive || modifyingCte(s);

function readOnlyViolation(origin: SafetyOrigin): { reject: SuiteError } {
  return {
    reject: toPlainSuiteError(
      suiteError(
        'READ_ONLY_VIOLATION',
        origin === 'app' ? 'This operation may only read' : 'This connection is read-only',
        { hint: 'Change the connection’s safe mode to run statements that write.' },
      ),
    ),
  };
}

/**
 * Allow, confirm or reject (spec 01 §4.5). Unknown statements count as writes; `app` never prompts and only reads;
 * `confirmAll` confirms every statement only from the editor and SQL files, and writes from anywhere else.
 */
export function decide(input: {
  level: SafeModeLevel;
  origin: SafetyOrigin;
  statements: StatementSummary[];
}): Decision {
  const { level, origin, statements } = input;
  const writes = statements.some((s) => !isRead(s));
  if (origin === 'app' || level === 'readOnly') return writes ? readOnlyViolation(origin) : 'allow';
  if (statements.length === 0) return 'allow';
  switch (level) {
    case 'off':
      return 'allow';
    case 'confirmDestructive':
      return statements.some(isDestructive) ? 'confirm' : 'allow';
    case 'confirmWrites':
      return writes ? 'confirm' : 'allow';
    case 'confirmAll':
      return origin === 'editor' || origin === 'sqlFile' || writes ? 'confirm' : 'allow';
  }
}

/** SAFE-2: production, at least one destructive statement, and the setting on. */
export function requiresTypedName(
  environment: EnvironmentTag,
  statements: StatementSummary[],
  typedConfirmationForProduction: boolean,
): boolean {
  return environment === 'production' && typedConfirmationForProduction && statements.some(isDestructive);
}
