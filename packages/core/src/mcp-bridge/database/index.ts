import type { BridgeMethodHandlers } from '../handlers';
import { explain, runQuery } from './read';
import { describeTable, schemaSummary, schemas } from './schema';

// WP 5.18 PR 3 (MCP-3): the bridge's database reads. Writes (`bridge.runWrite`) come in PR 7.
export const DATABASE_HANDLERS: BridgeMethodHandlers = {
  'bridge.runQuery': runQuery,
  'bridge.explain': explain,
  'bridge.schemas': schemas,
  'bridge.describeTable': describeTable,
  'bridge.schemaSummary': schemaSummary,
};
