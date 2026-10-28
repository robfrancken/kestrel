import { brand } from '@suite/brand';

import { listAccess, setAccess } from '../mcp-bridge/access';
import { mcpBridgeOf } from '../mcp-bridge';
import { setupSnippets } from '../mcp-bridge/snippets';
import { defineHandlers } from '../server/handlers';

// mcp.* (WP 5.18, 2.39.0): the suite MCP server's switch, each connection's access, the readable sources, the token,
// the setup snippets and the activity log.

export default defineHandlers({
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
  // This OS's snippets, from the launcher main handed the core; none without one.
  'mcp.snippets': (_params, { services }) => {
    const { launcher } = mcpBridgeOf(services).status();
    return launcher ? setupSnippets(launcher, brand.executableName, process.platform) : [];
  },
  'mcp.activity.list': ({ limit }, { services }) => mcpBridgeOf(services).activity(limit),
});
