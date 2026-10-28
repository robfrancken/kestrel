import { randomUUID } from 'node:crypto';

import { brand } from '@suite/brand';
import { MCP_ROWS_MAX_BYTES, MCP_TEXT_MAX, suiteError, type ConnectionConfig } from '@suite/contracts';

import { explainDeps, planOn } from '#core/explain/plan';
import { runtimeInternals } from '#core/runtime/internals';
import type { RuntimeSession } from '#core/runtime/managed-session';
import { boundedRead, type ReadCheck } from '#core/runtime/query/bounded-read';
import { engineDialect, summarize } from '#core/runtime/safety';
import { unseal } from '#core/runtime/sealed';
import { readOnlyStatements } from '#core/runtime/session-read-only';
import type { CoreServices, InternalSessionKey, OriginPort } from '#core/services';
import { refusal, type BridgeCallContext, type BridgeMethodHandler } from '../handlers';
import { cutText, resultCells } from './cells';
import { agentError, connectFailure } from './errors';
import { readStatement, writeStatement } from './statement';

// WP 5.18 plan §3.2.1, §3.2.2 and §3.2.4: an agent's reads and plans. Checks 1 to 5 run before anything connects: the
// connection is visible (the bridge's wrap), one statement, a read, no listed function, and a read-only session must
// exist (DuckDB, libSQL and the like read only when the connection itself is readOnly, Q5). The connection opens from
// the agent's own origin, which no window answers for, so a prompt fails at once; one with a pre-connect command is
// used only while the app has it open. The statement then passes layer 1 again on the session's dialect and the gate
// with origin mcp, and runs on a job session of its own, read-only, closed after the call. Nothing goes to query
// history, which is the user's per-tab record.

/** A result's columns, at most; a wider result is refused (security review of #433). */
export const MCP_COLUMNS_MAX = 1000;
/** A column's name and type are cut to this many characters. */
export const MCP_COLUMN_NAME_MAX = 256;

const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** The checked connection of a call that names one. */
export function connectionOf(context: BridgeCallContext): ConnectionConfig {
  if (!context.connection) throw suiteError('INTERNAL', 'The call names no connection');
  return context.connection.config;
}

/** Opens `config` for the agent when the app hasn't; never a pre-connect command, never a prompt. */
export async function openForAgent(
  services: CoreServices,
  config: ConnectionConfig,
  origin: OriginPort,
  signal: AbortSignal,
): Promise<void> {
  const { connections } = runtimeInternals(services);
  if (connections.info(config.id)) return;
  if (config.preConnect)
    throw refusal(
      'preConnectCommand',
      'This connection runs a command before it connects',
      `Open it in ${brand.name} first.`,
    );
  try {
    await connections.open(config.id, origin, signal);
  } catch (error) {
    throw connectFailure(error);
  }
}

/** The values an error of this connection could echo: its user and host, and the password it signed in with. */
export function secretsOf(services: CoreServices, config: ConnectionConfig): string[] {
  const values = [config.user, config.host];
  try {
    const runtime = runtimeInternals(services).connections.ready(config.id);
    values.push(
      unseal(runtime.password),
      runtime.preConnect?.user() ?? null,
      runtime.preConnect?.password() ?? null,
    );
  } catch {
    // Not open: nothing it signed in with to echo.
  }
  return values.filter((value): value is string => typeof value === 'string' && value.length > 0);
}

/** Checks 2 to 5, before anything connects; the statements that make a session read-only. */
function prepare(services: CoreServices, config: ConnectionConfig, sql: string) {
  const statement = readStatement(sql, engineDialect(services.drivers, config.engine), config.engine);
  const level = services.safety.effectiveLevel(config.id).level;
  const readOnly = readOnlyStatements(config.engine)?.(true, false) ?? (level === 'readOnly' ? [] : null);
  if (readOnly === null)
    throw refusal(
      'readOnlyUnavailable',
      'This engine has no read-only session, so agents read it only when its safe mode is read-only',
      `Set the connection’s safe mode to read-only in ${brand.name}.`,
    );
  return { statement, readOnly };
}

/**
 * Layer 1 again on the session's dialect (WP 5.6), then the gate with origin mcp, which never asks anyone. A write
 * (run_write) takes layer 1's write check, and the gate's mcpWrites.
 */
export function mcpCheck(services: CoreServices, config: ConnectionConfig, writes = false): ReadCheck {
  return async (sql, dialect, sessionKey) => {
    (writes ? writeStatement : readStatement)(sql, dialect, config.engine);
    const answer = await services.safety.check({
      connectionId: config.id,
      sessionKey,
      statements: summarize(sql, dialect),
      origin: 'mcp',
      ...(writes ? { mcpWrites: true } : {}),
    });
    if (!('allowed' in answer))
      throw refusal(
        'needsConfirmation',
        'This statement needs a person to confirm it',
        `Run it in ${brand.name}.`,
      );
  };
}

export const runQuery: BridgeMethodHandler<'bridge.runQuery'> = async (params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  const { statement, readOnly } = prepare(services, config, params.sql);
  await openForAgent(services, config, client.origin, signal);
  const settings = services.store.settings.get();
  const cells = resultCells();
  try {
    const read = await boundedRead(services, {
      connectionId: config.id,
      ...(params.database === undefined ? {} : { database: params.database }),
      sql: statement.sql,
      origin: 'mcp',
      agent: client.info.name,
      job: 'mcp',
      check: mcpCheck(services, config),
      readOnly,
      maxRows: Math.min(params.maxRows ?? settings['mcp.maxRows'], settings['mcp.maxRows']),
      maxBytes: MCP_ROWS_MAX_BYTES,
      timeoutMs: settings['mcp.timeoutSeconds'] * 1000,
      cell: cells.cell,
      signal,
    });
    if (read.columns.length > MCP_COLUMNS_MAX)
      throw suiteError('INVALID_INPUT', `The result has more than ${MCP_COLUMNS_MAX} columns: select fewer`);
    const columns = read.columns.map((column) => ({
      name: cutText(column.name, MCP_COLUMN_NAME_MAX),
      type: column.typeName ? cutText(column.typeName, MCP_COLUMN_NAME_MAX) : null,
    }));
    // The names come from the statement, so they count toward the 1 MiB too: the last rows give way.
    const rows = [...read.rows];
    let bytes = jsonBytes(columns) + jsonBytes(rows);
    let dropped = false;
    while (rows.length > 0 && bytes > MCP_ROWS_MAX_BYTES) {
      bytes -= jsonBytes(rows.pop()) + (rows.length > 0 ? 1 : 0);
      dropped = true;
    }
    return {
      columns,
      rows,
      truncated: {
        rows: read.truncated.rows,
        bytes: read.truncated.bytes || dropped,
        cells: cells.cuts(rows.length),
      },
      ms: read.ms,
    };
  } catch (error) {
    throw agentError(error, secretsOf(services, config));
  }
};

/** `session`, whose exclusive slots run `readOnly` first and name `agent` on their console entries. */
function agentSlots(
  session: RuntimeSession,
  readOnly: readonly string[],
  agent: string,
  signal: AbortSignal,
): RuntimeSession {
  const exclusive: RuntimeSession['exclusive'] = (origin, run, opts) =>
    session.exclusive(
      origin,
      async (driver, tools) => {
        for (const sql of readOnly) await tools.exec(sql, signal);
        return run(driver, tools);
      },
      { ...opts, agent },
    );
  return new Proxy(session, {
    get: (target, name, receiver): unknown =>
      name === 'exclusive' ? exclusive : (Reflect.get(target, name, receiver) as unknown),
  });
}

export const explain: BridgeMethodHandler<'bridge.explain'> = async (params, context) => {
  const { services, client, signal } = context;
  const config = connectionOf(context);
  const { statement, readOnly } = prepare(services, config, params.sql);
  await openForAgent(services, config, client.origin, signal);
  const { connections } = runtimeInternals(services);
  const key: InternalSessionKey = `job:mcp:${randomUUID()}`;
  const timeoutSeconds = services.store.settings.get()['mcp.timeoutSeconds'];
  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), timeoutSeconds * 1000);
  try {
    const session = await connections.session(config.id, key, {
      ...(params.database === undefined ? {} : { database: params.database }),
    });
    await mcpCheck(services, config)(statement.sql, session.dialect().sqlToolsDialect, key);
    const plan = await planOn(
      explainDeps(services),
      agentSlots(session, readOnly, client.info.name, signal),
      statement.sql,
      {
        analyze: false,
        signal: AbortSignal.any([signal, timeout.signal]),
        origin: 'mcp',
      },
    );
    const text = cutText(plan.raw.text, MCP_TEXT_MAX);
    return { text, truncated: text.length < plan.raw.text.length };
  } catch (error) {
    if (timeout.signal.aborted && !signal.aborted)
      throw suiteError('TIMEOUT', `The plan took longer than ${timeoutSeconds} s`);
    throw agentError(error, secretsOf(services, config));
  } finally {
    clearTimeout(timer);
    await connections.closeSession(config.id, key, 'rollback').catch(() => undefined);
  }
};
