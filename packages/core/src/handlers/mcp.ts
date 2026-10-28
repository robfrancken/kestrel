import { listAccess, setAccess } from '../mcp-bridge/access';
import { mcpBridgeOf } from '../mcp-bridge';
import { defineHandlers, pendingHandlers } from '../server/handlers';

// mcp.* (WP 5.18, 2.39.0): the suite MCP server's switch, each connection's access, the readable sources, the token
// and the activity log. PR 5 builds the setup snippets.

export default defineHandlers({
  ...pendingHandlers('5.18', ['mcp.snippets']),
  'mcp.status': (_params, { services }) => mcpBridgeOf(services).status(),
  'mcp.setEnabled': ({ enabled }, { services }) => mcpBridgeOf(services).setEnabled(enabled),
  'mcp.access.list': (_params, { services }) => listAccess(services),
  'mcp.access.set': (params, { services }) => {
    const access = setAccess(services, params);
    mcpBridgeOf(services).accessChanged(params.connectionId);
    return access;
  },
  'mcp.sources.set': ({ source, enabled }, { services }) => mcpBridgeOf(services).setSource(source, enabled),
  'mcp.rotateToken': (_params, { services }) => mcpBridgeOf(services).rotate(),
  'mcp.activity.list': ({ limit }, { services }) => mcpBridgeOf(services).activity(limit),
});
