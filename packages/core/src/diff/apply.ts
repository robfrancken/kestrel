import {
  suiteError,
  SuiteErrorException,
  toSuiteError,
  type ConfirmationRequired,
  type StatementSummary,
} from '@suite/contracts';
import type { Dialect } from '@suite/driver-api';
import type { SqlDialect } from '@suite/sql-tools';

import { runtimeInternals } from '../runtime/internals';
import type { RuntimeSession } from '../runtime/managed-session';
import { exclusive, rollbackQuietly, runCollecting, summaries } from '../runtime/table/statements';
import type { CoreServices } from '../services';
import { compareModels } from './compare';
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

/**
 * Reloads the target objects the script touches and compares them with what the compare saw, under the diff's own
 * options. Any difference refuses the apply with `targetChanged`: the script was written for the target as it was.
 */
async function checkTarget(
  session: RuntimeSession,
  held: HeldDiff,
  touched: ReadonlySet<string>,
  dialect: Dialect,
  objectKinds: Parameters<typeof loadScope>[2]['objectKinds'],
): Promise<void> {
  const now = await loadScope(session, held.target.scope, {
    engine: held.target.engine,
    kinds: new Set(held.options.kinds),
    objectKinds,
    signal: new AbortController().signal,
    only: touched,
  });
  const changed = compareModels(only(held.target, touched), now, { ...held.options, renames: [] }, dialect);
  if (changed.items.length > 0)
    throw suiteError('INVALID_INPUT', 'The target has changed since the schemas were compared.', {
      hint: 'Compare the schemas again.',
      data: { reason: 'targetChanged' },
    });
}

export async function applyDiff(
  services: Pick<CoreServices, 'connections' | 'safety' | 'events'>,
  held: HeldDiff,
  selection: readonly string[],
  confirmationToken?: string,
): Promise<ApplyResult> {
  const { connections } = runtimeInternals(services);
  const runtime = connections.ready(held.targetId);
  // The dialect diff.script writes with, so the statements are the bytes it showed.
  const dialect = runtime.dialect();
  const script = scriptSelection(held, selection, dialect, runtime.capabilities?.transactionalDdl === true);
  if (script.statements.length === 0) return { status: 'done', executed: 0 };

  const connectionId = held.targetId;
  const { database, schema } = held.target.scope;
  // The diff's own session: a token confirms this diff's statements and no other's.
  const sessionKey = `job:diff:${held.diffId}` as const;
  const session = await connections.session(connectionId, sessionKey, { database });
  try {
    await checkTarget(
      session,
      held,
      touchedBy(held, selection, script, dialect.sqlToolsDialect),
      dialect,
      runtime.capabilities?.objectKinds ?? null,
    );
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
    const { statements, transactional } = script;
    return await exclusive(session, async () => {
      let executed = 0;
      try {
        if (transactional) await runCollecting(session, 'BEGIN', 'structure');
        for (const sql of statements) {
          await runCollecting(session, sql, 'structure');
          executed += 1;
        }
        if (transactional) await runCollecting(session, 'COMMIT', 'structure');
        return { status: 'done' as const, executed };
      } catch (error) {
        if (transactional) {
          await rollbackQuietly(session, 'structure');
          executed = 0;
        }
        const failure = toSuiteError(error);
        throw new SuiteErrorException({
          ...failure,
          data: { ...failure.data, executedStatements: executed },
        });
      } finally {
        // DDL may have changed the schema even when it failed part-way.
        connections.invalidate(connectionId);
        services.events.broadcast('schema.invalidated', { connectionId, database, schema, ref: null });
      }
    });
  } finally {
    await connections.closeSession(connectionId, sessionKey, 'rollback').catch(() => undefined);
  }
}
