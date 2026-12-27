import { pendingHandlers } from '../server/handlers';

// 2.84.0: the connections agents proposed over MCP (bridge.proposeConnection), held in memory by the bridge until the
// user saves or dismisses one. The MCP build implements them; until then they are UNSUPPORTED.
export default pendingHandlers('5.18', ['connections.proposals.list', 'connections.proposals.dismiss']);
