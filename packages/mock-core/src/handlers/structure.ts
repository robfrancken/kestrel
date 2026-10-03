import type { ObjectRef, StructureOperation } from '@freetable/contracts';

import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { summarizeStatements } from '../runtime/safety';
import { structureSql } from '../runtime/sql';
import { applyStructure } from '../runtime/structure';

const refOf = (op: StructureOperation): ObjectRef | null =>
  op.kind === 'alterTable' ||
  op.kind === 'dropObject' ||
  op.kind === 'truncateTable' ||
  op.kind === 'renameObject'
    ? op.ref
    : null;

export default defineMockHandlers({
  'structure.preview': ({ connectionId, op }, { mock }) => {
    const engine = asMockEngine(mock.ready(connectionId).server.engine);
    const preview = structureSql(engine, op);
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
    const { statements } = structureSql(engine, op);
    const gate = mock.tokens.check({
      connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(statements, engine),
      origin: 'structure',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    applyStructure(server, database, op);
    for (const sql of statements)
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
    const ref = refOf(op);
    mock.events.broadcast('schema.invalidated', {
      connectionId,
      database: ref?.database ?? database,
      schema: ref?.schema ?? null,
      ref,
    });
    return { status: 'applied' as const, executed: statements.length };
  },
});
