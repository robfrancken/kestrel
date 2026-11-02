import { brand } from '@suite/brand';
import { isSuiteError, suiteError, type ConnectionConfig } from '@suite/contracts';
import { reportStatement } from '@suite/driver-api';

import { connectionSecrets } from '#core/runtime/connection-secrets';
import { transactionsOff } from '#core/runtime/capabilities';
import { runtimeInternals } from '#core/runtime/internals';
import { onJobSession, type ReadCheck } from '#core/runtime/query/bounded-read';
import { engineDialect } from '#core/runtime/safety';
import type { CoreServices } from '#core/services';
import { summaryLine } from '#core/timeline/text';
import { notVisible, refusal, type BridgeCallContext, type BridgeMethodHandler } from '../handlers';
import { visibleConnections, type VisibleConnection } from '../scope';
import { agentError } from './errors';
import { connectionOf, mcpCheck, openForAgent } from './read';
import { writeStatement } from './statement';

// WP 5.18 plan §3.2.5 (MCP-4): an agent's writes, on local environments only. The connection must be visible with its
// Writes switch on and must not be protected (its tag, its policy, or a linked staging or production environment);
// both are read again just before the statement runs, so a change after the call started still stops it, and a change
// while it runs cancels it (the bridge's revoke). The statement is one INSERT, UPDATE, DELETE, MERGE or REPLACE that
// isn't destructive and calls no listed function, checked again on the session's dialect, then by the gate with
// origin mcp and mcpWrites, where a confirmation is a refusal. It runs on a job session of its own that isn't
// read-only, in a transaction of its own that commits only if nothing stopped the call and the agent may still write
// there; otherwise the session's closing rollback undoes it (security review of #441). A write that changed more than
// the setting `mcp.writeRowsMax` rows is refused inside that transaction (`tooManyRows`), so the rollback undoes it
// too, and so is one whose driver didn't say how many rows it changed, so the cap always holds (#448). A revoke also cancels the
// statement on the server (MySQL's KILL QUERY). A refusal on a protected connection linked to the agent's Project
// goes on that Project's timeline with the agent as actor, as any block does; the statement isn't kept, since it can
// hold data. At most one a minute for each connection in each Project: retention keeps a Project's newest events, so
// an agent looping on the refusal would otherwise push the Project's history out.

/** How often a Project's timeline records blocked writes to one connection, at most. */
const BLOCKED_EVERY_MS = 60_000;
/** When each Project and connection last had a blocked write recorded, per core. */
const lastBlocked = new WeakMap<CoreServices, Map<string, number>>();

/** Appends the blocked write to the agent's Project's timeline; recording never changes the refusal. */
function recordBlocked(context: BridgeCallContext, visible: VisibleConnection): void {
  const { services, client } = context;
  const project = client.info.project;
  if (project === null) return;
  const recorded = lastBlocked.get(services) ?? new Map<string, number>();
  lastBlocked.set(services, recorded);
  const key = JSON.stringify([project.id, visible.config.id]);
  const now = Date.now();
  if (now - (recorded.get(key) ?? -Infinity) < BLOCKED_EVERY_MS) return;
  recorded.set(key, now);
  try {
    runtimeInternals(services).timeline.append({
      projectId: project.id,
      environmentKey: visible.environment.key,
      applet: 'database',
      kind: 'approval',
      outcome: 'blocked',
      summary: summaryLine(
        `An agent’s write to ${visible.config.name} was blocked: the connection is protected`,
      ),
      targetRef: visible.config.id,
      actor: { kind: 'agent', name: client.info.name },
      rung: 'block',
      rungSource: null,
      link: null,
      data: { tool: 'run_write', reason: 'protectedEnvironment' },
    });
  } catch (error) {
    services.logger.warn('Recording a blocked agent write on the timeline failed', {
      code: isSuiteError(error) ? error.code : undefined,
    });
  }
}

/** Refuses unless the agent may write to the connection as it stands now. */
function writableNow(context: BridgeCallContext, config: ConnectionConfig): void {
  const visible = visibleConnections(context.services, context.client.info.project).find(
    (v) => v.config.id === config.id,
  );
  if (!visible) throw notVisible();
  if (visible.protected) {
    recordBlocked(context, visible);
    throw refusal(
      'protectedEnvironment',
      'Agents never write to a protected connection (staging or production)',
      `Make the change in ${brand.name}.`,
    );
  }
  if (!visible.access.writes)
    throw refusal(
      'writesOff',
      'Agents may only read this connection',
      `The user can let agents write to it in ${brand.name}’s Settings → Agents, on local environments only.`,
    );
}

/** Just before the statement runs: access again, then layer 1 on the session's dialect and the gate with mcpWrites. */
function writeCheck(context: BridgeCallContext, config: ConnectionConfig): ReadCheck {
  const gate = mcpCheck(context.services, config, true);
  return (sql, dialect, sessionKey) => {
    writableNow(context, config);
    return gate(sql, dialect, sessionKey);
  };
}

export const runWrite: BridgeMethodHandler<'bridge.runWrite'> = async (params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  writableNow(context, config);
  // A write needs a transaction to cap it (bounded-read.ts): an engine without one is never written (WP 5.5 §2.11).
  if (transactionsOff(services.drivers.get(config.engine).info.capabilities))
    throw refusal(
      'writesOff',
      'This engine has no transactions, so agents can’t write to it',
      `Make the change in ${brand.name}.`,
    );
  const statement = writeStatement(params.sql, engineDialect(services.drivers, config.engine), config.engine);
  await openForAgent(services, config, client.origin, signal);
  const started = Date.now();
  const settings = services.store.settings.get();
  // Read once, when the call starts: a change while the write runs applies to the next one.
  const rowsMax = settings['mcp.writeRowsMax'];
  try {
    const { rowsAffected } = await onJobSession(
      services,
      {
        connectionId: config.id,
        ...(params.database === undefined ? {} : { database: params.database }),
        sql: statement.sql,
        origin: 'mcp',
        agent: client.info.name,
        job: 'mcp',
        check: writeCheck(context, config),
        readOnly: [],
        // Commits only while the agent may still write here (security review of #441).
        commitIf: () => writableNow(context, config),
        timeoutMs: settings['mcp.timeoutSeconds'] * 1000,
        signal,
      },
      async (driver, tools, stop) => {
        const result = await reportStatement(
          tools.opts,
          statement.sql,
          () =>
            driver.execute(statement.sql, {
              signal: stop.signal,
              batchSize: 100,
              onColumns: () => undefined,
              // RETURNING rows aren't sent back: the result is the count.
              onRows: () => Promise.resolve(),
            }),
          () => null,
        );
        // Still inside the write's transaction: the session's closing rollback undoes it.
        if (result.rowsAffected === null)
          throw suiteError(
            'INVALID_INPUT',
            'The database didn’t say how many rows the write changed, so it was rolled back',
            { hint: `Make the change in ${brand.name}.` },
          );
        if (result.rowsAffected > rowsMax)
          throw refusal(
            'tooManyRows',
            `The write changed more than ${rowsMax} rows, so it was rolled back`,
            `Change fewer rows in each call, or make the change in ${brand.name}.`,
          );
        return result;
      },
    );
    return { rowsAffected, ms: Date.now() - started };
  } catch (error) {
    throw agentError(error, await connectionSecrets(services, config));
  }
};
