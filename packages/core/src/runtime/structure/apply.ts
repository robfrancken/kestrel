import {
  SuiteErrorException,
  toSuiteError,
  type ConfirmationRequired,
  type StructureOperation,
} from '@suite/contracts';

import { statementsDigest } from '../edits/preview';
import { exclusive, rollbackQuietly, runCollecting } from '../table/statements';
import type { StructureDeps } from './index';
import { generate, previewKey, refOf } from './preview';

export type ApplyResult = { status: 'applied'; executed: number } | ConfirmationRequired;

/** The schema an operation changes, for schema.invalidated. */
function schemaOf(op: StructureOperation): string | null {
  if (op.kind === 'createTable') return op.table.schema;
  return refOf(op)?.schema ?? null;
}

/**
 * structure.apply (spec 01 §4.4, 02 §5.14): regenerates the statements and refuses them unless they are the previewed
 * ones, then runs them on `browse`: in one transaction when transactional, otherwise one at a time. A failure reports
 * in `data.executedStatements` how many statements stay applied. Whatever happened, once anything ran the schema
 * caches are dropped and schema.invalidated is emitted.
 */
export async function apply(
  deps: StructureDeps,
  connectionId: string,
  database: string | null,
  op: StructureOperation,
  confirmationToken?: string,
): Promise<ApplyResult> {
  const { connections, events, safety } = deps;
  const generated = await generate(deps, connectionId, database, op);
  const requestKey = previewKey(connectionId, database, op);
  deps.previews.check(requestKey, statementsDigest(generated.statements));
  const gate = await safety.check({
    connectionId,
    sessionKey: 'browse',
    statements: generated.summaries,
    origin: 'structure',
    ...(confirmationToken === undefined ? {} : { confirmationToken }),
  });
  if ('status' in gate) return gate;
  deps.previews.forget(requestKey);

  const { statements, transactional } = generated;
  if (statements.length === 0) return { status: 'applied', executed: 0 };
  const ref = refOf(op);
  const target = database ?? ref?.database ?? (op.kind === 'createTable' ? op.table.database : null) ?? null;
  const session = await connections.session(connectionId, 'browse', {
    database: target ?? connections.ready(connectionId).defaultDatabase(),
  });

  return exclusive(session, async () => {
    let executed = 0;
    try {
      if (transactional) await runCollecting(session, 'BEGIN', 'structure');
      for (const sql of statements) {
        await runCollecting(session, sql, 'structure');
        executed += 1;
      }
      if (transactional) await runCollecting(session, 'COMMIT', 'structure');
      return { status: 'applied' as const, executed: statements.length };
    } catch (error) {
      if (transactional) {
        await rollbackQuietly(session, 'structure');
        executed = 0;
      }
      const failure = toSuiteError(error);
      throw new SuiteErrorException({ ...failure, data: { ...failure.data, executedStatements: executed } });
    } finally {
      // DDL may have changed the schema even when it failed part-way.
      connections.invalidate(connectionId);
      events.broadcast('schema.invalidated', {
        connectionId,
        database: target,
        schema: schemaOf(op),
        ref: ref ? { ...ref, connectionId } : null,
      });
    }
  });
}
