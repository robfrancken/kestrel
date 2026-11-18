import {
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type ConfirmationRequired,
  type DiffObjectKind,
  type StatementSummary,
  type TableStructure,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import { runtimeInternals } from '../runtime/internals';
import type { RuntimeSession } from '../runtime/managed-session';
import { exclusive, rollbackQuietly, runCollecting, summaries } from '../runtime/table/statements';
import type { CoreServices } from '../services';
import { compareModels } from './compare';
import { rulesFor, type Family } from './engines';
import { loadScope } from './load';
import type { ScopeModel } from './model';
import { scriptSelection, type Script } from './script';
import type { HeldDiff } from './store';
import { referencedNames } from './tokens';

// diff.apply (WP 5.12 §2.5): regenerates exactly the statements diff.script returns for the selection, refuses them when
// the target changed since the compare, gates them with origin `structure` (statements from destructive items carry
// `dataLoss`, so production asks for the typed name), and runs them on the diff's own session: in one transaction when
// the script is transactional, otherwise one by one, reporting how many stayed applied when one fails.

export type ApplyResult = { status: 'done'; executed: number } | ConfirmationRequired;

/**
 * One summary per statement, as the gate classifies them; those from destructive items also carry the reason
 * `dataLoss` and count as destructive (K3): the classifier can't see that a narrowed column loses data.
 */
export function gatedSummaries(
  script: Pick<Script, 'statements' | 'dataLossStatements'>,
  dialect: SqlDialect,
): StatementSummary[] {
  return summaries(script.statements, dialect).map((s) =>
    script.dataLossStatements.has(s.index)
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

/** The names of the target objects a script touches: those its statements name, and the selected items' own. */
function touchedBy(
  held: HeldDiff,
  selection: readonly string[],
  script: Script,
  dialect: SqlDialect,
): Set<string> {
  const touched = new Set(script.statements.flatMap((sql) => [...referencedNames(sql, dialect)]));
  for (const id of selection) {
    const planned = held.planned.get(id);
    if (!planned) continue;
    touched.add(planned.item.name);
    if (planned.plan.type === 'trigger')
      for (const trigger of [planned.plan.source, planned.plan.target])
        if (trigger) touched.add(trigger.table);
  }
  return touched;
}

/** The held model, kept to the objects named in `names` (a trigger goes with its table). */
const only = (model: ScopeModel, names: ReadonlySet<string>): ScopeModel => ({
  ...model,
  tables: model.tables.filter((t) => names.has(t.ref.name)),
  triggers: model.triggers.filter((t) => names.has(t.table)),
  views: model.views.filter((v) => names.has(v.ref.name)),
  routines: model.routines.filter((r) => names.has(r.ref.name)),
  sequences: model.sequences.filter((s) => names.has(s.ref.name)),
  enums: model.enums.filter((e) => names.has(e.ref.name)),
});

/** What an ALTER or a SQLite rebuild of a table rests on, whatever kinds the diff compared. */
const TABLE_PARTS: readonly DiffObjectKind[] = ['table', 'column', 'index', 'constraint', 'foreignKey'];

/** A table's triggers as compared: a rebuild recreates the ones the compare saw. */
const triggersOf = (table: TableStructure | undefined): string =>
  JSON.stringify(
    [...(table?.triggers ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  );

/**
 * Reloads the target objects the script touches and compares them with what the compare saw. Any difference refuses
 * the apply with `targetChanged`: the script was written for the target as it was. A table is compared whole (its
 * columns, indexes, constraints, keys, comments, column order and triggers), whatever kinds the diff compared, because
 * a SQLite rebuild recreates it from the structure the compare saw and would drop anything added since.
 */
async function checkTarget(
  session: RuntimeSession,
  held: HeldDiff,
  touched: ReadonlySet<string>,
  dialect: Dialect,
  objectKinds: Parameters<typeof loadScope>[2]['objectKinds'],
  signal: AbortSignal,
): Promise<void> {
  // Tables are compared whole only when the compare loaded them: a diff of views alone holds none to compare with.
  const withTables = held.options.kinds.some((kind) => TABLE_PARTS.includes(kind));
  const kinds = new Set([...held.options.kinds, ...(withTables ? TABLE_PARTS : [])]);
  const now = await loadScope(session, held.target.scope, {
    engine: held.target.engine,
    kinds,
    objectKinds,
    signal,
    only: touched,
  });
  const then = only(held.target, touched);
  const options = {
    ...held.options,
    kinds: [...kinds],
    ignoreComments: false,
    ignoreColumnOrder: false,
    renames: [],
  };
  const changed =
    (await compareModels(then, now, options, dialect)).items.length > 0 ||
    then.tables.some((t) => triggersOf(t) !== triggersOf(now.tables.find((n) => n.ref.name === t.ref.name)));
  if (changed)
    throw suiteError('INVALID_INPUT', 'The target has changed since the schemas were compared.', {
      hint: 'Compare the schemas again.',
      data: { reason: 'targetChanged' },
    });
}

/** How long a Postgres statement may wait for a lock another session holds before the apply fails. */
const LOCK_TIMEOUT = '10s';

/** What runs after BEGIN, before the script: on Postgres a lock wait limit, so a lock held elsewhere can't hang it. */
export const prologue = (family: Family): string[] =>
  family === 'postgres' ? [`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`] : [];

/** Diffs being applied now: a second apply of one diff would share its session, so it is refused. */
const applying = new Set<string>();

const cancelled = () => suiteError('CANCELLED', 'The apply was cancelled.');

/** A part that opens its own transaction (a SQLite rebuild): its statements stay applied only once it commits. */
const ownsTransaction = (part: readonly string[]): boolean => part.some((sql) => /^\s*BEGIN\b/i.test(sql));

/**
 * Runs the script on `session`: in one transaction when it is transactional, otherwise one statement at a time. On a
 * failure or a cancel, a transaction still open (the script's own, or one a SQLite rebuild opened) is rolled back,
 * and `data.executedStatements` says how many statements stay applied: none of a transactional script; otherwise
 * each statement that committed on its own, and a part with its own transaction only once it committed whole.
 */
async function run(
  session: RuntimeSession,
  script: Script,
  family: Family,
  signal: AbortSignal,
): Promise<{ status: 'done'; executed: number }> {
  const { statements, transactional, partSizes } = script;
  const committed = (): boolean => session.state().transaction === 'idle';
  let stayed = 0;
  try {
    if (transactional)
      for (const sql of ['BEGIN', ...prologue(family)])
        await runCollecting(session, sql, 'structure', signal);
    let start = 0;
    for (const size of partSizes) {
      const part = statements.slice(start, start + size);
      const whole = ownsTransaction(part);
      for (const [i, sql] of part.entries()) {
        if (signal.aborted) throw cancelled();
        // The signal cancels the running statement on the server too.
        await runCollecting(session, sql, 'structure', signal);
        if (!transactional && !whole && committed()) stayed = start + i + 1;
      }
      start += size;
      if (!transactional && committed()) stayed = start;
    }
    if (signal.aborted) throw cancelled();
    if (transactional) await runCollecting(session, 'COMMIT', 'structure');
    return { status: 'done', executed: statements.length };
  } catch (error) {
    if (!committed()) await rollbackQuietly(session, 'structure');
    const failure = toSuiteError(error);
    throw new SuiteErrorException({ ...failure, data: { ...failure.data, executedStatements: stayed } });
  }
}

export async function applyDiff(
  services: Pick<CoreServices, 'connections' | 'safety' | 'events'>,
  held: HeldDiff,
  selection: readonly string[],
  confirmationToken?: string,
  signal: AbortSignal = new AbortController().signal,
): Promise<ApplyResult> {
  const { connections } = runtimeInternals(services);
  const runtime = connections.ready(held.targetId);
  // The dialect diff.script writes with, so the statements are the bytes it showed.
  const dialect = runtime.dialect();
  const script = await scriptSelection(
    held,
    selection,
    dialect,
    runtime.capabilities?.transactionalDdl === true,
  );
  if (script.statements.length === 0) return { status: 'done', executed: 0 };
  if (applying.has(held.diffId))
    throw suiteError('INVALID_INPUT', 'This comparison is being applied already.', {
      hint: 'Wait for it to finish, then compare the schemas again.',
    });
  applying.add(held.diffId);

  const connectionId = held.targetId;
  const { database, schema } = held.target.scope;
  // The diff's own session: a token confirms this diff's statements and no other's.
  const sessionKey = `job:diff:${held.diffId}` as const;
  try {
    const session = await connections.session(connectionId, sessionKey, { database });
    return await exclusive(session, async () => {
      await checkTarget(
        session,
        held,
        touchedBy(held, selection, script, dialect.sqlToolsDialect),
        dialect,
        runtime.capabilities?.objectKinds ?? null,
        signal,
      );
      // Between this check and BEGIN another client can still change the target: the window holds only the gate and
      // setSchema, a few milliseconds with no wait for the user (a confirmation answers at once, and its retry checks
      // again). On Postgres the script then runs in one transaction, so a conflicting change makes it fail and roll
      // back; on MySQL and SQLite a change landing in that window is as exposed as under structure.apply, which has
      // no check at all. Locking the target's tables for the check would block other clients for far longer.
      const gate = await services.safety.check({
        connectionId,
        sessionKey,
        statements: gatedSummaries(script, dialect.sqlToolsDialect),
        origin: 'structure',
        ...(confirmationToken === undefined ? {} : { confirmationToken }),
      });
      if ('status' in gate) return gate;
      // Unqualified names in view and routine bodies resolve in the target's schema.
      if (schema !== null && runtime.capabilities?.schemas === true) await session.setSchema(schema);
      try {
        return await run(session, script, rulesFor(held.target.engine).family, signal);
      } finally {
        // DDL may have changed the schema even when it failed part-way.
        connections.invalidate(connectionId);
        services.events.broadcast('schema.invalidated', { connectionId, database, schema, ref: null });
      }
    });
  } finally {
    applying.delete(held.diffId);
    await connections.closeSession(connectionId, sessionKey, 'rollback').catch(() => undefined);
  }
}
