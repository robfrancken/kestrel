import { pendingHandlers } from '#core/server/handlers';

// mcp.* (WP 5.18, 2.39.0): the suite MCP server's switch, each connection's access, the readable sources, the token,
// the setup snippets and the activity log. WP 5.18's PR 2 implements them, and PR 5 the snippets.

export default pendingHandlers('5.18', [
  'mcp.status',
  'mcp.setEnabled',
  'mcp.access.list',
  'mcp.access.set',
  'mcp.sources.set',
  'mcp.rotateToken',
  'mcp.snippets',
  'mcp.activity.list',
]);
