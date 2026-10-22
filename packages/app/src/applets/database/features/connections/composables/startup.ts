import { STARTUP_SQL_MAX_LENGTH, type EngineId } from '@suite/contracts';
import {
  splitStatements,
  startupProblems,
  STARTUP_SQL_MAX_STATEMENTS,
  tokenize,
  type SqlDialect,
  type StartupProblem,
  type StatementRange,
} from '@suite/sql-tools';

import type { FormDraft } from '../stores/draft';

// The Startup section's words (database 1.x §7.1): the summary line and the startup rule's problems, as i18n keys
// with their values. The rule itself is the one the core applies (`startupProblems`, §7.3).

/** A message for `t(key, values)`. */
export interface Message {
  key: string;
  values?: Record<string, string | number>;
}

const DIALECTS: readonly SqlDialect[] = ['postgres', 'mysql', 'mariadb', 'sqlite', 'duckdb'];

/** The SQL dialect of an engine: the editor's and the startup rule's. */
export const dialectOf = (engine: EngineId | null | undefined): SqlDialect =>
  DIALECTS.find((d) => d === engine) ?? 'generic';

/** The first word of SQL that isn't whitespace or a comment, upper-cased ("INSERT"); '' when there is none. */
function keywordOf(sql: string, dialect: SqlDialect): string {
  const first = tokenize(sql, dialect).find(
    (token) => token.type !== 'whitespace' && token.type !== 'comment',
  );
  return (first?.text ?? '').toUpperCase();
}

/** The statements startup SQL runs, numbered as the rule numbers them: empty and comment-only pieces don't count. */
const startupStatements = (sql: string, dialect: SqlDialect): StatementRange[] =>
  splitStatements(sql, dialect).filter((range) => keywordOf(range.text, dialect) !== '');

/** A problem's message: a whole-text one, or the statement's reason (by its kind when it isn't allowed at all). */
function problemMessage(problem: StartupProblem, keyword: string): Message {
  if (problem.statement === null) {
    if (problem.reason === 'tooLong')
      return {
        key: 'connections.startup.problem.tooLong',
        values: { max: STARTUP_SQL_MAX_LENGTH.toLocaleString() },
      };
    if (problem.reason === 'backslash') return { key: 'connections.startup.problem.backslash' };
    return {
      key: 'connections.startup.problem.tooManyStatements',
      values: { max: STARTUP_SQL_MAX_STATEMENTS },
    };
  }
  const values = { n: problem.statement, keyword };
  if (problem.reason !== 'notAllowed')
    return { key: `connections.startup.problem.${problem.reason}`, values };
  const kind =
    problem.kind === 'write' || problem.kind === 'ddl' || problem.kind === 'transaction'
      ? problem.kind
      : 'other';
  return { key: `connections.startup.problem.${kind}`, values };
}

/** Why the core would refuse this startup SQL, one message per problem; empty when it may run. */
export function startupMessages(sql: string, dialect: SqlDialect): Message[] {
  const statements = startupStatements(sql, dialect);
  return startupProblems(sql, dialect).map((problem) =>
    problemMessage(
      problem,
      problem.statement === null ? '' : keywordOf(statements[problem.statement - 1]?.text ?? '', dialect),
    ),
  );
}

/** How many statements the startup SQL runs (the rule's count: empty and comment-only ones don't). */
export const statementCount = (sql: string, dialect: SqlDialect): number =>
  startupStatements(sql, dialect).length;

/** The collapsed section's line: "Startup SQL: 2 statements · Pre-connect: aws", each part only when set. */
export function startupSummary(draft: FormDraft): Message[] {
  const parts: Message[] = [];
  const count = statementCount(draft.startupSql ?? '', dialectOf(draft.engine));
  if (count > 0)
    parts.push(
      count === 1
        ? { key: 'connections.startup.summarySqlOne' }
        : { key: 'connections.startup.summarySql', values: { count } },
    );
  const program = draft.preConnect?.command.split(/[\\/]/).pop() ?? '';
  if (program !== '') parts.push({ key: 'connections.startup.summaryPreConnect', values: { name: program } });
  return parts;
}
