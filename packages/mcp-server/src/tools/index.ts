import type { McpTool } from '@suite/contracts';

import { describeTable, explainQuery, listConnections, listSchemas, runQuery, runWrite } from './database';
import { getFinding, listFindings } from './review';
import type { SuiteTool } from './tool';

/** The tools this server has. The bridge decides which are listed now (plan §3.3); PRs 9 and 10 add their sources'. */
export const SUITE_TOOLS: readonly SuiteTool[] = [
  listConnections,
  listSchemas,
  describeTable,
  runQuery,
  explainQuery,
  runWrite,
  listFindings,
  getFinding,
];

/** Listed while the bridge can't be reached, so the agent learns why from a call (plan §3.3). */
export const ALWAYS_LISTED: readonly McpTool[] = [
  'list_connections',
  'list_schemas',
  'describe_table',
  'run_query',
  'explain_query',
];
