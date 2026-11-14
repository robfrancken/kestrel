import {
  stricterRung,
  suiteError,
  toPlainSuiteError,
  type EnvironmentTag,
  type Rung,
  type SafetyFloor,
  type TeamOrigin,
  type SuiteError,
  type SafeModeLevel,
  type SafetyOrigin,
  type StatementSummary,
  type SuiteErrorException,
} from '@suite/contracts';
import {
  countStatements,
  opensFiles,
  STARTUP_SQL_MAX_STATEMENTS,
  startupProblems,
  tokenize,
  type SqlDialect,
  type Token,
} from '@suite/sql-tools';

// The safety gate's rules (spec 01 §4.5): what a level does with a set of classified statements from an origin, and how
// a team floor (suite principles §4.3) tightens that.

export type Decision = 'allow' | 'confirm' | { reject: SuiteError };

const isRead = (s: StatementSummary): boolean =>
  s.classification.kind === 'read' && !s.classification.reasons.includes('disablesReadOnly');

/**
 * The placeholder classifier (WP 0.2, until WP 1.4) doesn't look inside a modifying CTE, so `WITH … AS (DELETE …)`
 * can come back `destructive: false`. Until then the gate treats any write that starts with WITH as destructive.
 */
export function modifyingCte(s: StatementSummary): boolean {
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
 * The refusal of SQL that opens or writes a file by name, or installs or loads an extension (`opensFiles`: SQLite's
 * ATTACH and VACUUM INTO; DuckDB's ATTACH, COPY, EXPORT and IMPORT DATABASE, INSTALL and LOAD, WP 5.4), at every level
 * and from every origin (ROB-124): the core reaches only the files the user chose. `at` says where it is.
 */
export const opensFilesError = (dialect: SqlDialect, at = ''): SuiteErrorException =>
  dialect === 'duckdb'
    ? suiteError(
        'UNSUPPORTED',
        `${at}DuckDB ATTACH, COPY, EXPORT, IMPORT, INSTALL and LOAD aren't allowed: they reach files or extensions outside the connection.`,
        { hint: 'Open the other file as its own connection, or use Import and Export.' },
      )
    : suiteError(
        'UNSUPPORTED',
        `${at}SQLite ATTACH and VACUUM INTO aren't allowed: they open or write files outside the connection.`,
        { hint: 'Open the other database file as its own connection, or back this one up instead.' },
      );

const MCP_REFUSALS = {
  writesOff: {
    message: 'Agents may only read this connection',
    hint: 'Let agents write to this connection in the agent settings. Only local environments allow it.',
  },
  kindNotAllowed: {
    message: 'Agents may only insert, update, delete, merge or replace rows',
    hint: 'Run other statements in the app.',
  },
  needsConfirmation: {
    message: 'This statement needs a person to confirm it',
    hint: 'Run it in the app, where you can review it and confirm.',
  },
} as const;

/**
 * Origin `mcp` (WP 5.18): an agent's statement over the MCP bridge. `writesOff` when the connection doesn't let agents
 * write; `kindNotAllowed` for anything but DML; `needsConfirmation` where any other origin would ask, because the
 * bridge can ask nobody.
 */
function mcpRefusal(reason: keyof typeof MCP_REFUSALS): { reject: SuiteError } {
  const { message, hint } = MCP_REFUSALS[reason];
  return {
    reject: toPlainSuiteError(suiteError('READ_ONLY_VIOLATION', message, { hint, data: { reason } })),
  };
}

/** The statements an agent may write (WP 5.18 plan §3.2.5): DML, alone or as a WITH's main statement. */
const MCP_DML = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE', 'REPLACE']);
/** Words that reach files or programs from a DML-looking statement (COPY, LOAD DATA, INTO OUTFILE or DUMPFILE). */
const MCP_NEVER = new Set(['COPY', 'LOAD', 'OUTFILE', 'DUMPFILE']);

/** The index after the parenthesised group that opens at `at`, or -1 when it never closes. */
function afterGroup(tokens: Token[], at: number): number {
  let depth = 0;
  for (let i = at; i < tokens.length; i++) {
    const text = tokens[i]?.text;
    if (text === '(') depth++;
    else if (text === ')' && --depth === 0) return i + 1;
  }
  return -1;
}

/**
 * The statement's main keyword, upper-cased: its first word, or after `WITH [RECURSIVE] name [(columns)] AS [NOT]
 * [MATERIALIZED] (…), …` the word that follows the last common table expression. Null when the shape is anything else.
 */
function mainVerb(tokens: Token[]): string | null {
  const word = (i: number): string | undefined => tokens[i]?.text.toUpperCase();
  if (word(0) !== 'WITH') return word(0) ?? null;
  let at = word(1) === 'RECURSIVE' ? 2 : 1;
  for (;;) {
    at++; // the expression's name
    if (tokens[at]?.text === '(' && (at = afterGroup(tokens, at)) < 0) return null;
    if (word(at++) !== 'AS') return null;
    if (word(at) === 'NOT') at++;
    if (word(at) === 'MATERIALIZED') at++;
    if (tokens[at]?.text !== '(' || (at = afterGroup(tokens, at)) < 0) return null;
    if (tokens[at]?.text !== ',') return word(at) ?? null;
    at++;
  }
}

/**
 * What origin `mcp` may write with `mcpWrites` (review of #421): a write whose main statement is INSERT, UPDATE, DELETE,
 * MERGE or REPLACE, with no COPY, LOAD, OUTFILE or DUMPFILE anywhere outside strings and comments. Never DDL, a
 * transaction, a session statement or one the classifier doesn't know. A column named `load` is refused too: the gate
 * fails closed. The MCP bridge refuses the same before the gate (run_write, WP 5.18 plan §3.2.5).
 */
export function isMcpDml(s: StatementSummary, dialect: SqlDialect): boolean {
  if (s.classification.kind !== 'write') return false;
  const tokens = tokenize(s.sql, dialect).filter((t) => t.type !== 'whitespace' && t.type !== 'comment');
  if (
    tokens.some(
      (t) => (t.type === 'keyword' || t.type === 'identifier') && MCP_NEVER.has(t.text.toUpperCase()),
    )
  )
    return false;
  return MCP_DML.has(mainVerb(tokens) ?? '');
}

/** Origin `mcp` never confirms: a confirmation becomes a refusal. Every other decision stands. */
export function withoutConfirmation(origin: SafetyOrigin, decision: Decision): Decision {
  return origin === 'mcp' && decision === 'confirm' ? mcpRefusal('needsConfirmation') : decision;
}

function startupViolation(): { reject: SuiteError } {
  return {
    reject: toPlainSuiteError(
      suiteError('READ_ONLY_VIOLATION', 'Startup SQL may only change session settings or read', {
        hint: 'Edit the connection’s startup SQL so it only sets session options or reads.',
      }),
    ),
  };
}

/**
 * Allow, confirm or reject (spec 01 §4.5). SQL that opens or writes a file by name is rejected first, everywhere;
 * unknown statements count as writes; `app` never prompts and only reads; `startup` never prompts either and takes
 * what the shared startup rule admits (spec 10.5 §7.3), at every level; `confirmAll` confirms every statement only
 * from the editor and SQL files, and writes from anywhere else. `mcp` (WP 5.18) reads at every level, and writes only
 * DML with `mcpWrites`, decided as the editor at no less than `confirmDestructive`, and never confirmed. `ai` (WP 5.17)
 * asks before every statement that isn't a read, and every destructive one, at every level, `off` included: at
 * `readOnly` a write is rejected and a destructive read (the gate's reachesOutside) asks; anything else is the editor's.
 */
export function decide(input: {
  level: SafeModeLevel;
  origin: SafetyOrigin;
  statements: StatementSummary[];
  /** The connection's dialect. */
  dialect: SqlDialect;
  /** Origin `mcp` only: the bridge found the connection lets agents write, on an environment that isn't protected. */
  mcpWrites?: boolean;
}): Decision {
  const { level, origin, statements, dialect } = input;
  if (statements.some((s) => opensFiles(s.sql, dialect)))
    return { reject: toPlainSuiteError(opensFilesError(dialect)) };
  if (origin === 'startup') {
    // A T-SQL piece is a batch of statements: count what's inside (review of WP 5.3 PR 2).
    const count = statements.reduce((sum, s) => sum + countStatements(s.sql, dialect), 0);
    return count <= STARTUP_SQL_MAX_STATEMENTS &&
      statements.every((s) => startupProblems(s.sql, dialect).length === 0)
      ? 'allow'
      : startupViolation();
  }
  const writes = statements.some((s) => !isRead(s));
  if (origin === 'ai') {
    if (level === 'readOnly' && writes) return readOnlyViolation(origin);
    if (writes || statements.some(isDestructive)) return 'confirm';
    return decide({ ...input, origin: 'editor' });
  }
  if (origin === 'mcp' && writes && level !== 'readOnly') {
    if (input.mcpWrites !== true) return mcpRefusal('writesOff');
    if (!statements.every((s) => isMcpDml(s, dialect))) return mcpRefusal('kindNotAllowed');
    const asEditor = decide({
      level: level === 'off' ? 'confirmDestructive' : level,
      origin: 'editor',
      statements,
      dialect,
    });
    return withoutConfirmation('mcp', asEditor);
  }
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

/**
 * The rung a team floor asks of a batch (suite principles §4.3): a destructive statement needs the floor's destructive
 * rung, and never less than its write rung (it writes too); any other statement that isn't a read needs the write
 * rung. The strictest over the batch; null when the floor names nothing that applies.
 */
export function floorRung(statements: StatementSummary[], floor: SafetyFloor): Rung | null {
  let needed: Rung | null = null;
  for (const s of statements) {
    if (isRead(s)) continue;
    for (const rung of isDestructive(s) ? [floor.destructive, floor.write] : [floor.write])
      if (rung !== undefined) needed = needed === null ? rung : stricterRung(needed, rung);
  }
  return needed;
}

/**
 * The Project environment a team line names: the first whose own floor asks the merged rung of these statements, so a
 * block from one Project is never blamed on another's confirm.
 */
export function teamFor(
  floors: { floor: SafetyFloor; from: (TeamOrigin & { rungs: SafetyFloor })[] },
  statements: StatementSummary[],
): TeamOrigin | null {
  const rung = floorRung(statements, floors.floor);
  const found = floors.from.find((f) => floorRung(statements, f.rungs) === rung) ?? floors.from[0];
  return found ? { projectName: found.projectName, environmentKey: found.environmentKey } : null;
}

/**
 * Tightens a safe-mode decision with a team floor; never loosens it. `block` rejects READ_ONLY_VIOLATION naming the
 * Project environment; `typed` asks at least for confirmation with the typed name; `preview` and `confirm` ask at least
 * for confirmation (the dialog shows the exact statements, which is the preview). The `app` and `startup` origins are left as they are (neither ever confirms).
 * `raised` is true when the floor changed the decision.
 */
export function applyFloor(input: {
  decision: Decision;
  origin: SafetyOrigin;
  statements: StatementSummary[];
  floor: SafetyFloor;
  team: TeamOrigin;
}): { decision: Decision; rung: Rung | null; typed: boolean; raised: boolean } {
  const { decision, origin } = input;
  const unchanged = { decision, rung: null, typed: false, raised: false };
  if (origin === 'app' || origin === 'startup' || typeof decision === 'object') return unchanged;
  const rung = floorRung(input.statements, input.floor);
  if (rung === null || rung === 'allow') return unchanged;
  if (rung === 'block')
    return {
      decision: {
        reject: toPlainSuiteError(
          suiteError('READ_ONLY_VIOLATION', 'The team’s project file blocks these statements here', {
            hint: `The project file of ${input.team.projectName} blocks this in ${input.team.environmentKey}.`,
          }),
        ),
      },
      rung,
      typed: false,
      raised: true,
    };
  return { decision: 'confirm', rung, typed: rung === 'typed', raised: decision === 'allow' };
}
