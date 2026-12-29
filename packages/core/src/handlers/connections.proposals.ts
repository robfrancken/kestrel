import { endProposal, listProposals } from '../mcp-bridge/database/propose';
import { defineHandlers } from '../server/handlers';

// 2.84.0: the connections agents proposed over MCP (bridge.proposeConnection), held in memory until the user saves
// one with its password, dismisses it, or it expires (mcp-bridge/database/propose.ts).
export default defineHandlers({
  'connections.proposals.list': (_params, { services }) => listProposals(services),
  'connections.proposals.dismiss': ({ id }, { services }) => endProposal(services, id),
});
