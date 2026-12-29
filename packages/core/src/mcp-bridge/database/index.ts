import type { BridgeMethodHandlers } from '../handlers';
import { proposeConnection } from './propose';
import { explain, runQuery } from './read';
import { describeTable, schemaSummary, schemas } from './schema';
import { runWrite } from './write';

// WP 5.18 PR 3 (MCP-3): the bridge's database reads; PR 7 (MCP-4): its writes, on local environments only. 2.84.0: a
// connection proposed for the user to review (propose.ts).
export const DATABASE_HANDLERS: BridgeMethodHandlers = {
  'bridge.runQuery': runQuery,
  'bridge.runWrite': runWrite,
  'bridge.explain': explain,
  'bridge.schemas': schemas,
  'bridge.describeTable': describeTable,
  'bridge.schemaSummary': schemaSummary,
  'bridge.proposeConnection': proposeConnection,
};
