import {
  toSuiteError,
  type CodeBinding,
  type CodeFailedQuery,
  type ResolvedEnvironment,
} from '@suite/contracts';
import { tokenize } from '@suite/sql-tools';
import { ExternalLink, Telescope, TriangleAlert } from '@lucide/vue';

import type { CommandDefinition, HandoffArgs } from '#app/shell/types';
import { attempt, workbench } from '../composables/context';
import { dialectForDriver } from '#app/shared/lens';
import { storedRun, useRunsStore, type QueryEvent, type RunRecord } from '../stores/runs';
import { useWorkbenchUiStore } from '../stores/ui';
import { chooseConnection, enginesForDriver } from './choose';
import { failingSqlPosition } from './failing-sql';

// Query-lens design §4 (amended: Explain hands off to database.openSqlWithPlan) and hand-off #2 (amendment 5): Explain,
// Open and Open failing SQL in the database applet. Each picks the connection for the environment the run ran in
// (§4.2) and hands the statement to the database applet's command, which opens a pre-filled tab and runs nothing.
// Explain hands it over as the run captured it: database.openSqlWithPlan opens the connection and fills the values in
// itself (capture design §7, query-lens §4.7, 13.20f), as for the request inspector. Open and Open failing SQL open
// the connection with the database applet's connections.open (its prompts, its errors) and have the core fill the
// values in through its dialect (code.queries.inline) first. The code applet never runs SQL; values never go into
// comments.

export type HandoffAction = 'explain' | 'open' | 'failing';

const COMMANDS: Record<HandoffAction, string> = {
  explain: 'database.openSqlWithPlan',
  open: 'query.newTab',
  failing: 'database.openSqlAtError',
};
const OPEN_CONNECTION = 'connections.open';
/** The hand-off catalogue's cap on a payload's values (contracts' handoffs.ts): the tab only counts them. */
const HANDOFF_BINDINGS_MAX = 1000;

/** A statement to hand over: a captured query, or the one a QueryException reports. */
type Statement = Pick<CodeFailedQuery, 'sql' | 'bindings' | 'driver' | 'database' | 'altered'>;

/** Statements whose plan the database applet's explain shows (`@suite/sql-tools` classifies the same leading words). */
const EXPLAINABLE = new Set(['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH']);

/** Whether the database applet is there to take the action, and the query's driver has an engine to open it on. */
export function canHandOff(action: HandoffAction, driver: string | undefined): boolean {
  const { commands } = workbench();
  return (
    enginesForDriver(driver).length > 0 &&
    commands.exists(OPEN_CONNECTION) &&
    commands.exists(COMMANDS[action])
  );
}

/**
 * Explain for a query: hidden (null) for a statement without a plan; else on, or off with the reason a plan can't be
 * had (§4.1): a value the loader altered, or named placeholders the event has no names for.
 */
export function explainState(event: QueryEvent): 'on' | 'altered' | 'namedPlaceholders' | null {
  const tokens = tokenize(event.sql, dialectForDriver(event.driver)).filter(
    (token) => token.type !== 'whitespace' && token.type !== 'comment',
  );
  const first = tokens.find((token) => token.type !== 'punctuation');
  if (!first || !EXPLAINABLE.has(first.text.toUpperCase())) return null;
  if (event.altered === true) return 'altered';
  const named = tokens.some(
    (token, i) =>
      (token.type === 'parameter' && token.text !== '?') ||
      (token.text === ':' && tokens[i + 1]?.type === 'identifier' && tokens[i + 1]?.start === token.end),
  );
  return named ? 'namedPlaceholders' : 'on';
}

/** 1-based line and column of an offset, as the editor counts them. */
function editorPosition(sql: string, offset: number): { offset: number; line: number; column: number } {
  const before = sql.slice(0, offset);
  const lineStart = before.lastIndexOf('\n') + 1;
  return { offset, line: before.split('\n').length, column: offset - lineStart + 1 };
}

/** The run's environment with its links; null for a run outside any Project environment. */
async function placeOf(record: RunRecord): Promise<ResolvedEnvironment | null> {
  const target = record.target;
  if (target.kind !== 'environment') return null;
  const { core } = workbench();
  return core.projects
    .resolve({ projectId: target.projectId, environmentKey: target.environmentKey })
    .catch(() => null);
}

/** The connection to hand over on: the one link that fits, else the user's choice. Null when there's none. */
async function connectionFor(
  record: RunRecord,
  statement: Statement,
  place: ResolvedEnvironment | null,
): Promise<string | null> {
  const ctx = workbench();
  const { connections } = await ctx.core.connections.list();
  const choice = chooseConnection({
    driver: statement.driver,
    database: statement.database,
    links: place?.links ?? null,
    connections,
    environmentTag: place?.environment.tag ?? null,
  });
  if (choice.kind === 'hidden') return null;
  if (choice.kind === 'use') return choice.connectionId;
  const pick = await useWorkbenchUiStore().pickConnection({
    reason: choice.kind === 'menu' ? null : choice.reason,
    options: choice.options,
    driver: statement.driver ?? '',
    environment: place?.environment.name ?? null,
    linkTo:
      choice.kind === 'picker' && choice.canLink && place
        ? { project: place.project.name, environment: place.environment.name, tag: place.environment.tag }
        : null,
  });
  if (!pick) return null;
  if (pick.link && place && record.target.kind === 'environment') {
    const { projectId, environmentKey } = record.target;
    const linked = await attempt('code.explain.error.link', async () => {
      await ctx.core.projects.link({
        projectId,
        environmentKey,
        applet: 'database',
        kind: 'connection',
        targetId: pick.connectionId,
      });
      return true;
    });
    if (!linked) return null;
  }
  return pick.connectionId;
}

/** What goes to the database applet: the SQL with its values filled in or not, and where its error is. */
interface Filled {
  sql: string;
  inlined: boolean;
  position?: number;
}

/**
 * The values filled in by the core, or the original SQL and its placeholders with a toast saying why not: the core
 * declined, or refused the call itself (more values than it takes, say). Either way the tab still opens.
 */
async function inline(connectionId: string, statement: Statement, position: number | null): Promise<Filled> {
  const ctx = workbench();
  const at = position === null ? {} : { position };
  const kept = (reason: string): Filled => {
    ctx.toasts.show({ kind: 'warning', title: ctx.i18n.t('code.explain.notInlined'), description: reason });
    return { sql: statement.sql, inlined: false, ...at };
  };
  // A value the loader cut or replaced would go in wrong, so its statement keeps its placeholders (§4.5).
  if (statement.altered) return kept(ctx.i18n.t('code.explain.reason.altered'));
  try {
    const result = await ctx.core.code.queries.inline({
      connectionId,
      sql: statement.sql,
      bindings: statement.bindings,
      ...at,
    });
    return result.inlined ? result : kept(ctx.i18n.t(`code.explain.reason.${result.reason}`));
  } catch (error) {
    const e = toSuiteError(error);
    // The statement came in a valid event, so a call the core refuses is past its limits: 1 MB of SQL, 100,000 values.
    return kept(e.code === 'INVALID_INPUT' ? ctx.i18n.t('code.explain.reason.tooLarge') : e.message);
  }
}

/**
 * Hands a statement of a run to the database applet. A cancelled picker, secret or host-key prompt stops it without a
 * toast (§4.5); a refused inline still opens the tab, with the placeholders.
 */
export async function handOff(
  action: HandoffAction,
  record: RunRecord,
  statement: Statement,
  message?: string,
): Promise<void> {
  const ctx = workbench();
  if (!canHandOff(action, statement.driver)) return;
  const place = await placeOf(record);
  const connectionId = await connectionFor(record, statement, place);
  if (connectionId === null) return;
  const envelope = (payload: unknown): HandoffArgs =>
    place && record.target.kind === 'environment'
      ? {
          projectId: record.target.projectId,
          environmentKey: record.target.environmentKey,
          targetId: connectionId,
          payload,
        }
      : { targetId: connectionId, payload };
  if (action === 'explain') {
    // Past the catalogue's cap the database applet can't fill the values in, and says why.
    const payload = {
      sql: statement.sql,
      bindings: statement.bindings.slice(0, HANDOFF_BINDINGS_MAX),
      mode: 'plan',
    };
    await attempt('code.explain.error.open', () => ctx.commands.execute(COMMANDS.explain, envelope(payload)));
    return;
  }
  if ((await ctx.commands.execute(OPEN_CONNECTION, { connectionId })) === false) return;
  const position =
    action === 'failing' && message !== undefined
      ? failingSqlPosition({ message, sql: statement.sql, driver: statement.driver })
      : null;
  const result = await inline(connectionId, statement, position);
  // Past the catalogue's cap the tab counts the cap; the toast has already said why nothing was filled in.
  const bindings: CodeBinding[] = result.inlined ? [] : statement.bindings.slice(0, HANDOFF_BINDINGS_MAX);
  const args =
    action === 'open'
      ? { sql: result.sql, connectionId }
      : envelope({
          sql: result.sql,
          bindings,
          position: result.position === undefined ? null : editorPosition(result.sql, result.position),
        });
  await attempt('code.explain.error.open', () => ctx.commands.execute(COMMANDS[action], args));
}

/** The run a command names: one a tab shows, else one from the history. */
async function runById(runId: string): Promise<RunRecord | undefined> {
  const found = useRunsStore().find(runId);
  if (found) return found;
  const stored = await attempt('code.explain.error.run', () => workbench().core.code.history.get({ runId }));
  return stored ? storedRun(stored) : undefined;
}

/** The query at `queryIndex` among the run's queries (not its events). */
async function queryOf(
  runId: string,
  queryIndex: number,
): Promise<{ record: RunRecord; query: QueryEvent } | null> {
  const record = await runById(runId);
  const query = record?.output.queries[queryIndex];
  return record && query ? { record, query } : null;
}

const inCode = (c: { 'applet.id': string | null }): boolean => c['applet.id'] === 'code';

/**
 * code.explainInDatabase and code.openFailingSql are catalogue hand-offs (their args come in the envelope's payload);
 * code.openInDatabase isn't. They need a run and a query, so the palette doesn't list them.
 */
export function explainCommands(): CommandDefinition<unknown>[] {
  return [
    {
      id: 'code.explainInDatabase',
      title: 'code.command.explainInDatabase',
      category: 'code.category',
      icon: Telescope,
      palette: false,
      when: inCode,
      handoff: { kinds: [] },
      run: async (args) => {
        const { runId, queryIndex } = (args as HandoffArgs<{ runId: string; queryIndex: number }>).payload;
        const found = await queryOf(runId, queryIndex);
        if (found && explainState(found.query) === 'on') await handOff('explain', found.record, found.query);
      },
    },
    {
      id: 'code.openInDatabase',
      title: 'code.command.openInDatabase',
      category: 'code.category',
      icon: ExternalLink,
      palette: false,
      when: inCode,
      run: async (args) => {
        const { runId, queryIndex } = args as { runId: string; queryIndex: number };
        const found = await queryOf(runId, queryIndex);
        if (found) await handOff('open', found.record, found.query);
      },
    },
    {
      id: 'code.openFailingSql',
      title: 'code.command.openFailingSql',
      category: 'code.category',
      icon: TriangleAlert,
      palette: false,
      when: inCode,
      handoff: { kinds: [] },
      run: async (args) => {
        const { runId } = (args as HandoffArgs<{ runId: string }>).payload;
        const record = await runById(runId);
        const exception = record?.output.exception;
        if (record && exception?.query) await handOff('failing', record, exception.query, exception.message);
      },
    },
  ];
}
