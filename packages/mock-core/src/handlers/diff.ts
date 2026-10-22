import { asMockEngine } from '../fixtures/engines';
import { defineMockHandlers } from '../runtime/define';
import { checkTarget, compare, heldDiff, laravelMigration, lossyStatements, script } from '../runtime/diff';
import { summarizeStatements, withDataLoss } from '../runtime/safety';

// diff.* (WP 4.1 for WP 5.12). Apply changes the target under the `structure` safety origin.

export default defineMockHandlers({
  'diff.compare': ({ source, target, options }, { mock }) => {
    const engineOf = (connectionId: string) => asMockEngine(mock.ready(connectionId).server.engine);
    return compare(
      mock,
      [engineOf(source.connectionId), engineOf(target.connectionId)],
      target.connectionId,
      options,
    );
  },
  'diff.script': ({ diffId, selection, format }, { mock }) => {
    const scripted = script(heldDiff(mock, diffId), selection);
    const text =
      format === 'laravel'
        ? laravelMigration(scripted.statements)
        : scripted.statements.map((sql) => `${sql};\n`).join('');
    return { text, ...scripted };
  },
  'diff.apply': ({ diffId, selection, confirmationToken }, { mock }) => {
    const found = heldDiff(mock, diffId);
    mock.ready(found.targetId);
    const { statements } = script(found, selection);
    checkTarget(found);
    const gate = mock.tokens.check({
      connectionId: found.targetId,
      // The diff's own session, as the core's: a token confirms this diff's statements and no other's.
      sessionKey: `job:diff:${diffId}`,
      statements: withDataLoss(
        summarizeStatements(statements, found.engine),
        lossyStatements(found, selection),
      ),
      origin: 'structure',
      confirmationToken,
    });
    if ('status' in gate) return gate;
    for (const sql of statements)
      mock.console({
        connectionId: found.targetId,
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
    return { status: 'done' as const, executed: statements.length };
  },
});
