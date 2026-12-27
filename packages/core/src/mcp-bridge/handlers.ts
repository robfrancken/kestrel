import {
  isSuiteError,
  MCP_BRIDGE_METHODS,
  MCP_BRIDGE_SERVER_LINE_MAX,
  MCP_CALLS_PER_CLIENT_MAX,
  MCP_PROTECTED_CALLS_MAX,
  MCP_REASONS,
  suiteError,
  type McpActivity,
  type McpBridgeMethodName,
  type McpClientInfo,
  type McpReason,
  type McpTool,
  type ParsedParamsOf,
  type ResultOf,
} from '@suite/contracts';
import type { BridgeHandlers } from '@suite/rpc';

import type { CoreServices, OriginPort } from '#core/services';
import type { ActivityLog } from './activity';
import { switchedOn, toMcpConnection, visibleConnections, type VisibleConnection } from './scope';
import type { BridgeClient } from './server';

// WP 5.18 plan §3.1.2–§3.1.5: every bridge call after prove goes through `wrap`. It refuses `busy` past four calls in
// flight for the client, refuses a call while the user has its switch off (a source, or `mcp.monitor` for the monitor's
// tools: `sourceOff`, read again at every call), checks that a connection the call names is visible to it
// (`notVisible`, one answer for every reason), refuses `busy` past two calls on a protected connection across all
// clients, links the call's signal to its connection's access so turning that off cancels it (for a write, turning its
// Writes switch off or protecting the connection too), and records the call in the activity log.

type Methods = typeof MCP_BRIDGE_METHODS;
/** The methods a proven client calls; hello and prove are the handshake's. */
export type BridgeCallMethod = Exclude<McpBridgeMethodName, 'bridge.hello' | 'bridge.prove'>;

export interface BridgeCallContext {
  services: CoreServices;
  /** The agent: its core origin, which has no window, and what it proved. Never the rpc connection (review of #427). */
  client: { readonly origin: OriginPort; readonly info: McpClientInfo };
  /** Aborted when the client cancels or goes, or when the connection's access no longer lets it see it. */
  signal: AbortSignal;
  /** The connection the call names, already checked visible; null for a call that names none. */
  connection: VisibleConnection | null;
  /** Names what the call read in the activity log, once the handler knows the agent may see it: a site's name. */
  target: (name: string) => void;
}

export type BridgeMethodHandler<M extends BridgeCallMethod> = (
  params: ParsedParamsOf<Methods, M>,
  context: BridgeCallContext,
) => ResultOf<Methods, M> | Promise<ResultOf<Methods, M>>;

export type BridgeMethodHandlers = { [M in BridgeCallMethod]?: BridgeMethodHandler<M> };

/** The tool each call stands for in the activity log; the schema resource reads as `list_schemas`. */
const TOOL_OF: Record<BridgeCallMethod, McpTool> = {
  'bridge.connections': 'list_connections',
  'bridge.schemas': 'list_schemas',
  'bridge.schemaSummary': 'list_schemas',
  'bridge.describeTable': 'describe_table',
  'bridge.runQuery': 'run_query',
  'bridge.explain': 'explain_query',
  'bridge.runWrite': 'run_write',
  'bridge.findings.list': 'list_findings',
  'bridge.findings.get': 'get_finding',
  'bridge.requests.list': 'list_requests',
  'bridge.requests.get': 'get_request',
  'bridge.deploys.list': 'list_deploys',
  'bridge.monitor.servers': 'monitor_list_servers',
  'bridge.monitor.alerts': 'monitor_list_alerts',
  'bridge.monitor.errorGroups': 'monitor_list_error_groups',
  'bridge.monitor.logs': 'monitor_search_logs',
  'bridge.proposeConnection': 'propose_connection',
};

/** A bridge refusal: INVALID_INPUT with its reason, and what to do instead when there is something. */
export const refusal = (reason: McpReason, message: string, hint?: string) =>
  suiteError('INVALID_INPUT', message, { ...(hint === undefined ? {} : { hint }), data: { reason } });

/** The most a handler's result may hold as JSON: the bridge's line, less room for the reply's own frame around it. */
export const BRIDGE_RESULT_MAX_BYTES = MCP_BRIDGE_SERVER_LINE_MAX - 4096;

/** One answer for an unknown id, one not opted in, one out of scope and one that needs confirming again. */
export const notVisible = () => refusal('notVisible', 'No connection with that id is available to agents');
const busy = () => refusal('busy', 'Too many calls are running; try again when one finishes');
const sourceOff = () => refusal('sourceOff', 'The user hasn’t turned this on for agents');
const cancelled = () => suiteError('CANCELLED', 'Cancelled: agents can no longer see this connection');

const reasonOf = (error: unknown): McpReason | null => {
  const reason = isSuiteError(error) ? (error.data as { reason?: unknown } | undefined)?.reason : undefined;
  return (MCP_REASONS as readonly unknown[]).includes(reason) ? (reason as McpReason) : null;
};

/** The calls running now, so access and caps can find them. */
export interface CallRegistry {
  /** Calls on `connectionId`, across every client. */
  on(connectionId: string): number;
  /** Aborts every call on a connection its client may no longer see, or, for a write, no longer write to. */
  revoke(stillAllowed: (client: BridgeClient, connectionId: string, writes: boolean) => boolean): void;
}

/** The bridge's handlers for calls after prove: each method in the catalog, implemented or not, is checked first. */
export function bridgeCallHandlers(deps: {
  services: CoreServices;
  activity: ActivityLog;
  clientOf: (rpc: { id: string }) => BridgeClient | null;
  implemented: BridgeMethodHandlers;
}): { handlers: Omit<BridgeHandlers, 'bridge.hello' | 'bridge.prove'>; calls: CallRegistry } {
  const { services, activity } = deps;
  const running = new Set<{
    client: BridgeClient;
    connectionId: string | null;
    writes: boolean;
    controller: AbortController;
  }>();
  const inFlight = new Map<BridgeClient, number>();

  const wrap =
    <M extends BridgeCallMethod>(method: M) =>
    async (
      params: ParsedParamsOf<Methods, M>,
      { signal, origin }: { signal: AbortSignal; origin: { id: string } },
    ) => {
      const client = deps.clientOf(origin);
      if (!client?.info) throw suiteError('INTERNAL', 'Not proven');
      const proven: BridgeCallContext['client'] = { origin: client.origin, info: client.info };
      const started = Date.now();
      // NoParams parses to undefined.
      const named = params as { connectionId?: string; findingId?: string } | undefined;
      const connectionId = named?.connectionId ?? null;
      const entry: Omit<McpActivity, 'id' | 'at' | 'status' | 'reason' | 'ms'> = {
        agent: proven.info.name,
        projectId: proven.info.project?.id ?? null,
        tool: TOOL_OF[method],
        target: named?.findingId ?? null,
      };
      try {
        if ((inFlight.get(client) ?? 0) >= MCP_CALLS_PER_CLIENT_MAX) throw busy();
        if (!switchedOn(services, TOOL_OF[method])) throw sourceOff();
        let connection: VisibleConnection | null = null;
        if (connectionId !== null) {
          connection =
            visibleConnections(services, proven.info.project).find((v) => v.config.id === connectionId) ??
            null;
          if (!connection) throw notVisible();
          entry.target = connection.config.name;
          if (connection.protected && calls.on(connectionId) >= MCP_PROTECTED_CALLS_MAX) throw busy();
        }
        const handler = deps.implemented[method];
        if (!handler) throw suiteError('UNSUPPORTED', `${method} isn’t available yet`);
        const controller = new AbortController();
        const call = { client, connectionId, writes: method === 'bridge.runWrite', controller };
        running.add(call);
        inFlight.set(client, (inFlight.get(client) ?? 0) + 1);
        try {
          const result = await handler(params, {
            services,
            client: proven,
            signal: AbortSignal.any([signal, controller.signal]),
            connection,
            target: (name) => {
              entry.target = name;
            },
          });
          // Access turned off as the handler finished: what it read never reaches the agent (review of #433). A write
          // that returned committed before it saw the revoke, so it says so (security review of #441).
          if (controller.signal.aborted && !call.writes) throw cancelled();
          activity.record({ ...entry, status: 'ok', reason: null, ms: Date.now() - started });
          return result;
        } catch (error) {
          // Access turned off mid-call: whatever the handler threw, the agent hears CANCELLED.
          if (controller.signal.aborted) throw cancelled();
          throw error;
        } finally {
          running.delete(call);
          const left = (inFlight.get(client) ?? 1) - 1;
          if (left > 0) inFlight.set(client, left);
          else inFlight.delete(client);
        }
      } catch (error) {
        const reason = reasonOf(error);
        activity.record({
          ...entry,
          status: reason === null ? 'error' : 'refused',
          reason: reason ?? (isSuiteError(error) ? error.code : 'INTERNAL'),
          ms: Date.now() - started,
        });
        throw error;
      }
    };

  const calls: CallRegistry = {
    on: (connectionId) => [...running].filter((call) => call.connectionId === connectionId).length,
    revoke(stillAllowed) {
      for (const { client, connectionId, writes, controller } of running)
        if (connectionId !== null && !stillAllowed(client, connectionId, writes)) controller.abort();
    },
  };

  const handlers = Object.fromEntries(
    (Object.keys(MCP_BRIDGE_METHODS) as McpBridgeMethodName[])
      .filter((method): method is BridgeCallMethod => method !== 'bridge.hello' && method !== 'bridge.prove')
      .map((method) => [method, wrap(method)]),
  ) as Omit<BridgeHandlers, 'bridge.hello' | 'bridge.prove'>;
  return { handlers, calls };
}

/** The handlers PR 2 implements; later PRs add theirs to this map. */
export const BRIDGE_HANDLERS: BridgeMethodHandlers = {
  'bridge.connections': (_params, { services, client }) =>
    visibleConnections(services, client.info.project).map((v) => toMcpConnection(v, client.info.project)),
};
