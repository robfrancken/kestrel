import {
  stricterRung,
  suiteError,
  type ConfirmationRequired,
  type EngineId,
  type Rung,
  type SafeModeLevel,
  type SafetyFloor,
  type SafetyOrigin,
  type StatementSummary,
  type TeamOrigin,
} from '@suite/contracts';
import { classify, opensFiles, splitStatements } from '@suite/sql-tools';

import { sqlDialect, type MockEngine } from '../fixtures/engines';
import { floorForConnection } from './protection';
import type { MockState } from './state';

// The safety gate, emulated (spec 01 §4.5): classify, apply the level, tighten it with the team floors of the
// connection's Project environments (suite principles §4.3), issue single-use confirmation tokens.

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

/**
 * Marks the statements a caller knows lose data (WP 4.1: the schema diff's narrowed types and dropped enum values)
 * with the reason `dataLoss`, which makes them destructive, as the core's gate will.
 */
export function withDataLoss(statements: StatementSummary[], lossy: ReadonlySet<string>): StatementSummary[] {
  return statements.map((s) =>
    lossy.has(s.sql)
      ? {
          ...s,
          classification: {
            ...s.classification,
            destructive: true,
            reasons: [...s.classification.reasons, 'dataLoss' as const],
          },
        }
      : s,
  );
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
  /**
   * The caller's own floor, as the core's SafetyGateInput.atLeast: `'confirm'` asks where the level and team floors
   * would allow (WP 5.9: EXPLAIN ANALYZE on a protected connection). It never changes a rejection.
   */
  atLeast?: 'confirm' | undefined;
  /** The canonical text of the parameter values the statements run with (WP 5.13): a token covers them. */
  params?: string | undefined;
}

/**
 * Whether the level asks for confirmation. Throws READ_ONLY_VIOLATION for writes at level readOnly. Origin `ai` (WP
 * 5.17) asks before every write and every destructive statement at every level, `off` included. The mock leaves out the
 * core's reachesOutside: it has no list of the functions that reach outside a connection.
 */
function needsConfirmation(level: SafeModeLevel, { statements, origin }: Gate): boolean {
  const writes = statements.some((s) => s.classification.kind !== 'read');
  if (origin === 'app') return false;
  if (
    origin === 'ai' &&
    level !== 'readOnly' &&
    (writes || statements.some((s) => s.classification.destructive))
  )
    return true;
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

/** The floor's rung for a batch: destructive statements need its destructive rung and at least its write rung. */
function floorRung(statements: StatementSummary[], floor: SafetyFloor): Rung | null {
  let needed: Rung | null = null;
  for (const s of statements) {
    if (s.classification.kind === 'read') continue;
    for (const rung of s.classification.destructive ? [floor.destructive, floor.write] : [floor.write])
      if (rung !== undefined) needed = needed === null ? rung : stricterRung(needed, rung);
  }
  return needed;
}

interface Decision {
  confirm: boolean;
  /** The floor's rung, when one applied. */
  rung: Rung | null;
  typed: boolean;
  raised: boolean;
  team: TeamOrigin | null;
}

/**
 * The core's opensFilesError, at every level and from every origin: UNSUPPORTED for SQLite SQL that opens or writes a
 * file by name (ATTACH, VACUUM INTO), and for DuckDB SQL that reaches files or extensions (ATTACH, COPY, EXPORT and
 * IMPORT DATABASE, INSTALL, LOAD; WP 5.4). Other engines have none.
 */
export function refuseFileStatements(
  engine: EngineId,
  statements: readonly Pick<StatementSummary, 'sql'>[],
): void {
  if (engine === 'sqlite' && statements.some((s) => opensFiles(s.sql, 'sqlite')))
    throw suiteError(
      'UNSUPPORTED',
      "SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.",
      { hint: 'Open the other database file as its own connection, or back this one up instead.' },
    );
  if (engine === 'duckdb' && statements.some((s) => opensFiles(s.sql, 'duckdb')))
    throw suiteError(
      'UNSUPPORTED',
      "DuckDB ATTACH, COPY, EXPORT, IMPORT, INSTALL and LOAD aren't allowed: they reach files or extensions outside the connection.",
      { hint: 'Open the other file as its own connection, or use Import and Export.' },
    );
}

/**
 * The level's answer, tightened (never loosened) by a team floor or the caller's `atLeast`. Throws
 * READ_ONLY_VIOLATION, or first, at every level and from every origin, the file refusals (refuseFileStatements).
 */
function decide(mock: MockState, level: SafeModeLevel, gate: Gate): Decision {
  refuseFileStatements(mock.connection(gate.connectionId).engine, gate.statements);
  const confirm = needsConfirmation(level, gate);
  const floors = gate.origin === 'app' ? null : floorForConnection(mock, gate.connectionId);
  const rung = floors ? floorRung(gate.statements, floors.floor) : null;
  // The Project environment whose own floor set the rung (the core's teamFor).
  const setBy = floors?.from.find((f) => floorRung(gate.statements, f.rungs) === rung) ?? floors?.from[0];
  const team = setBy ? { projectName: setBy.projectName, environmentKey: setBy.environmentKey } : null;
  if (team === null || rung === null || rung === 'allow')
    return {
      confirm: confirm || gate.atLeast === 'confirm',
      rung: null,
      typed: false,
      raised: false,
      team: null,
    };
  if (rung === 'block')
    throw suiteError('READ_ONLY_VIOLATION', 'The team’s project file blocks these statements here', {
      hint: `The project file of ${team.projectName} blocks this in ${team.environmentKey}.`,
    });
  return { confirm: true, rung, typed: rung === 'typed', raised: !confirm, team };
}

const digest = (gate: Gate, level: SafeModeLevel, rung: Rung | null): string =>
  [
    gate.connectionId,
    gate.sessionKey,
    level,
    rung ?? '',
    gate.params ?? '',
    ...gate.statements.map((s) => s.sql),
  ].join('\u0000');

/** Issues confirmation tokens and checks them: bound to the exact statements, valid 5 minutes, usable once. */
export class TokenStore {
  private readonly tokens = new Map<string, { digest: string; expiresAt: number }>();

  constructor(private readonly mock: MockState) {}

  confirmationFor(gate: Gate): ConfirmationRequired | null {
    const { level } = effectiveLevel(this.mock, gate.connectionId);
    const decision = decide(this.mock, level, gate);
    if (!decision.confirm) return null;
    const connection = this.mock.connection(gate.connectionId);
    const token = `tok_${this.mock.id()}`;
    this.tokens.set(token, {
      digest: digest(gate, level, decision.rung),
      expiresAt: this.mock.now().getTime() + TOKEN_TTL_MS,
    });
    const typedBySafeMode =
      connection.environment === 'production' &&
      this.mock.settings['safety.typedConfirmationForProduction'] &&
      gate.statements.some((s) => s.classification.destructive);
    const { team, rung } = decision;
    return {
      status: 'needsConfirmation',
      token,
      level,
      environment: connection.environment,
      connectionName: connection.name,
      statements: gate.statements,
      requireTypedName: typedBySafeMode || decision.typed,
      ...(team && rung && (decision.raised || (decision.typed && !typedBySafeMode))
        ? { teamFloor: { ...team, rung } }
        : {}),
    };
  }

  /**
   * Allows the statements, asks for confirmation, or throws READ_ONLY_VIOLATION / CONFIRMATION_INVALID / UNSUPPORTED.
   */
  check(gate: Gate & { confirmationToken?: string | undefined }): { allowed: true } | ConfirmationRequired {
    const { level } = effectiveLevel(this.mock, gate.connectionId);
    const decision = decide(this.mock, level, gate);
    if (!decision.confirm) return { allowed: true };
    if (gate.confirmationToken === undefined) {
      const confirmation = this.confirmationFor(gate);
      return confirmation ?? { allowed: true };
    }
    const issued = this.tokens.get(gate.confirmationToken);
    this.tokens.delete(gate.confirmationToken);
    if (
      !issued ||
      issued.expiresAt < this.mock.now().getTime() ||
      issued.digest !== digest(gate, level, decision.rung)
    )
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
