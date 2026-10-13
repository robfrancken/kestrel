import {
  suiteError,
  type ConfirmationRequired,
  type SafeModeLevel,
  type SafetyOrigin,
  type StatementSummary,
} from '@suite/contracts';
import { classify, splitStatements } from '@suite/sql-tools';

import { sqlDialect, type MockEngine } from '../fixtures/engines';
import type { MockState } from './state';

// The safety gate, emulated (spec 01 §4.5): classify, apply the level, issue single-use confirmation tokens.

const TOKEN_TTL_MS = 5 * 60 * 1000;

/** Splits and classifies a script; offsets are in `sql`. */
export function summarize(sql: string, engine: MockEngine): StatementSummary[] {
  return splitStatements(sql, sqlDialect(engine)).map((range, index) => ({
    index,
    sql: range.text,
    start: range.start,
    end: range.end,
    classification: classify(range.text, sqlDialect(engine)),
  }));
}

/** Summaries of generated statements, with offsets as if they were joined by ";\n". */
export function summarizeStatements(statements: string[], engine: MockEngine): StatementSummary[] {
  let at = 0;
  return statements.map((sql, index) => {
    const summary = {
      index,
      sql,
      start: at,
      end: at + sql.length,
      classification: classify(sql, sqlDialect(engine)),
    };
    at += sql.length + 2;
    return summary;
  });
}

export function effectiveLevel(
  mock: MockState,
  connectionId: string,
): { level: SafeModeLevel; source: 'connection' | 'environmentDefault' } {
  const connection = mock.connection(connectionId);
  if (connection.safeMode !== 'default') return { level: connection.safeMode, source: 'connection' };
  return {
    level: mock.settings['safety.defaultLevels'][connection.environment],
    source: 'environmentDefault',
  };
}

interface Gate {
  connectionId: string;
  sessionKey: string;
  statements: StatementSummary[];
  origin: SafetyOrigin;
}

/** Whether the level asks for confirmation. Throws READ_ONLY_VIOLATION for writes at level readOnly. */
function needsConfirmation(level: SafeModeLevel, { statements, origin }: Gate): boolean {
  const writes = statements.some((s) => s.classification.kind !== 'read');
  if (origin === 'app') return false;
  switch (level) {
    case 'off':
      return false;
    case 'readOnly':
      if (writes)
        throw suiteError('READ_ONLY_VIOLATION', 'This connection is read-only', {
          hint: 'Change the connection’s safe mode to run statements that write.',
        });
      return false;
    case 'confirmDestructive':
      return statements.some((s) => s.classification.destructive);
    case 'confirmWrites':
      return writes;
    case 'confirmAll':
      return origin === 'editor' || origin === 'sqlFile' || writes;
  }
}

const digest = (gate: Gate, level: SafeModeLevel): string =>
  [gate.connectionId, gate.sessionKey, level, ...gate.statements.map((s) => s.sql)].join('\u0000');

/** Issues confirmation tokens and checks them: bound to the exact statements, valid 5 minutes, usable once. */
export class TokenStore {
  private readonly tokens = new Map<string, { digest: string; expiresAt: number }>();

  constructor(private readonly mock: MockState) {}

  confirmationFor(gate: Gate): ConfirmationRequired | null {
    const { level } = effectiveLevel(this.mock, gate.connectionId);
    if (!needsConfirmation(level, gate)) return null;
    const connection = this.mock.connection(gate.connectionId);
    const token = `tok_${this.mock.id()}`;
    this.tokens.set(token, {
      digest: digest(gate, level),
      expiresAt: this.mock.now().getTime() + TOKEN_TTL_MS,
    });
    return {
      status: 'needsConfirmation',
      token,
      level,
      environment: connection.environment,
      connectionName: connection.name,
      statements: gate.statements,
      requireTypedName:
        connection.environment === 'production' &&
        this.mock.settings['safety.typedConfirmationForProduction'] &&
        gate.statements.some((s) => s.classification.destructive),
    };
  }

  /** Allows the statements, asks for confirmation, or throws READ_ONLY_VIOLATION / CONFIRMATION_INVALID. */
  check(gate: Gate & { confirmationToken?: string | undefined }): { allowed: true } | ConfirmationRequired {
    const { level } = effectiveLevel(this.mock, gate.connectionId);
    if (!needsConfirmation(level, gate)) return { allowed: true };
    if (gate.confirmationToken === undefined) {
      const confirmation = this.confirmationFor(gate);
      return confirmation ?? { allowed: true };
    }
    const issued = this.tokens.get(gate.confirmationToken);
    this.tokens.delete(gate.confirmationToken);
    if (!issued || issued.expiresAt < this.mock.now().getTime() || issued.digest !== digest(gate, level))
      throw suiteError(
        'CONFIRMATION_INVALID',
        'The confirmation has expired or does not match these statements',
        {
          hint: 'Review the statements and confirm again.',
        },
      );
    return { allowed: true };
  }
}
