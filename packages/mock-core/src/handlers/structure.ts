import {
  SuiteErrorException,
  toSuiteError,
  type ObjectRef,
  type StructureOperation,
  type TableStructure,
} from '@suite/contracts';

import { asMockEngine } from '../fixtures/engines';
import { structureOf } from '../fixtures/servers';
import { defineMockHandlers, type MockContext } from '../runtime/define';
import { summarizeStatements } from '../runtime/safety';
import { structureSql } from '../runtime/sql';
import { applyStructure } from '../runtime/structure';

/** An alterTable runs change by change, so a failure can say how far it got; anything else is one step. */
const stepsOf = (op: StructureOperation): StructureOperation[] =>
  op.kind === 'alterTable' ? op.changes.map((change) => ({ ...op, changes: [change] })) : [op];

const refOf = (op: StructureOperation): ObjectRef | null =>
  op.kind === 'alterTable' ||
  op.kind === 'dropObject' ||
  op.kind === 'truncateTable' ||
  op.kind === 'renameObject'
    ? op.ref
    : null;

/** The table an alterTable changes, as schema.table reports it now (the core reads it fresh for every ALTER). */
function currentOf(
  mock: MockContext['mock'],
  connectionId: string,
  database: string | null,
  op: StructureOperation,
): TableStructure | null {
  if (op.kind !== 'alterTable') return null;
  const relation = mock.relation({ ...op.ref, connectionId, database: database ?? op.ref.database });
  return structureOf(mock.ready(connectionId).server, relation);
}

export default defineMockHandlers({
  'structure.preview': ({ connectionId, database, op }, { mock }) => {
    const engine = asMockEngine(mock.ready(connectionId).server.engine);
    const preview = structureSql(engine, op, currentOf(mock, connectionId, database, op));
    const confirmation = mock.tokens.confirmationFor({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(preview.statements, engine),
      origin: 'structure',
    });
    return { ...preview, confirmation };
  },
  'structure.apply': ({ connectionId, database, op, confirmationToken }, { mock }) => {
    const { server } = mock.ready(connectionId);
    const engine = asMockEngine(server.engine);
    const { statements, transactional } = structureSql(
      engine,
      op,
      currentOf(mock, connectionId, database, op),
    );
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(statements, engine),
      origin: 'structure',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    const ref = refOf(op);
    const invalidate = (): void =>
      mock.events.broadcast('schema.invalidated', {
        connectionId,
        database: ref?.database ?? database,
        schema: ref?.schema ?? null,
        ref,
      });
    // Like the core (spec 02 §5.14): a failure reports in data.executedStatements how many statements stay applied,
    // none when the engine runs DDL in a transaction. (The mock can't roll back, so there earlier steps stay.)
    let executed = 0;
    try {
      for (const step of stepsOf(op)) {
        // Built before the step changes the table, from the structure the step starts from.
        const stepStatements = structureSql(
          engine,
          step,
          currentOf(mock, connectionId, database, step),
        ).statements;
        applyStructure(server, database, step);
        for (const sql of stepStatements) {
          executed += 1;
          mock.console({
            connectionId,
            sessionKey: 'browse',
            origin: 'structure',
            sql,
            startedAt: mock.iso(),
            durationMs: 2,
            status: 'ok',
            rowCount: null,
            rowsAffected: null,
            error: null,
          });
        }
      }
    } catch (error) {
      invalidate();
      const failure = toSuiteError(error);
      throw new SuiteErrorException({
        ...failure,
        data: { ...failure.data, executedStatements: transactional ? 0 : executed },
      });
    }
    invalidate();
    return { status: 'applied' as const, executed: statements.length };
  },
});
