import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { summarizeStatements } from '../runtime/safety';
import { rowChangeSql } from '../runtime/sql';
import { applyChanges, editable } from '../runtime/tables';

export default defineMockHandlers({
  'edits.preview': ({ ref, changes }, { mock }) => {
    const { structure, key } = editable(mock, ref);
    const engine = asMockEngine(mock.ready(ref.connectionId).server.engine);
    const statements = rowChangeSql(engine, structure.ref, structure, key, changes);
    const confirmation = mock.tokens.confirmationFor({
      connectionId: ref.connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(statements, engine),
      origin: 'grid',
    });
    return { statements, confirmation };
  },
  'edits.commit': ({ ref, changes, confirmationToken }, { mock }) => {
    const { structure, key, rows } = editable(mock, ref);
    const engine = asMockEngine(mock.ready(ref.connectionId).server.engine);
    // Regenerated exactly as the preview did: what you review is what runs (spec 01 §4.4).
    const statements = rowChangeSql(engine, structure.ref, structure, key, changes);
    const gate = mock.tokens.check({
      connectionId: ref.connectionId,
      sessionKey: 'browse',
      statements: summarizeStatements(statements, engine),
      origin: 'grid',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    const applied = applyChanges(structure, key, rows, changes, engine);
    rows.splice(0, rows.length, ...applied.rows);
    for (const [i, sql] of statements.entries()) {
      mock.console({
        connectionId: ref.connectionId,
        sessionKey: 'browse',
        origin: 'grid',
        sql,
        startedAt: mock.iso(),
        durationMs: 1,
        status: 'ok',
        rowCount: null,
        rowsAffected: applied.results[i]?.rowsAffected ?? null,
        error: null,
      });
    }
    return { status: 'applied' as const, results: applied.results };
  },
});
