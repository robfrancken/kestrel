import type { McpTool } from '@suite/contracts';

import {
  describeTable,
  explainQuery,
  listConnections,
  listSchemas,
  proposeConnection,
  runQuery,
  runWrite,
} from './database';
import { listDeploys } from './deploy';
import { listMonitorAlerts, listMonitorErrorGroups, listMonitorServers, searchMonitorLogs } from './monitor';
import { getFinding, listFindings } from './review';
import { getRequest, listRequests } from './sites';
import type { SuiteTool } from './tool';

/** The tools this server has. The bridge decides which are listed now (plan §3.3). */
export const SUITE_TOOLS: readonly SuiteTool[] = [
  listConnections,
  listSchemas,
  describeTable,
  runQuery,
  explainQuery,
  runWrite,
  proposeConnection,
  listFindings,
  getFinding,
  listRequests,
  getRequest,
  listDeploys,
  listMonitorServers,
  listMonitorAlerts,
  listMonitorErrorGroups,
  searchMonitorLogs,
];

/** Listed while the bridge can't be reached, so the agent learns why from a call (plan §3.3). */
export const ALWAYS_LISTED: readonly McpTool[] = [
  'list_connections',
  'list_schemas',
  'describe_table',
  'run_query',
  'explain_query',
];
