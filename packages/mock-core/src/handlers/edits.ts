import type { CellValue } from '@suite/contracts';

import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { windowValue } from '../runtime/results';
import { summarizeStatements } from '../runtime/safety';
import { rowChangeSql } from '../runtime/sql';
import { applyChanges, editable } from '../runtime/tables';

/** A returned row as the grid gets it: windowed like a result page, as the core does, so large values stay previews. */
const windowed = (row: Record<string, CellValue>): Record<string, CellValue> =>
  Object.fromEntries(Object.entries(row).map(([name, value]) => [name, windowValue(value)]));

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
    const results = applied.results.map((r) => ({ ...r, row: r.row && windowed(r.row) }));
    return { status: 'applied' as const, results };
  },
});
