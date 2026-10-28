import {
  mcpAccessList,
  mcpActivity,
  mcpSnippets,
  mcpStatus,
  setMcpAccess,
  setMcpEnabled,
  setMcpSource,
} from '../runtime/mcp';
import { defineMockHandlers } from '../runtime/define';

// mcp.* (WP 5.18, 2.39.0): the suite MCP server's switch, access, sources, snippets and activity.

export default defineMockHandlers({
  'mcp.status': (_params, { mock }) => mcpStatus(mock),
  'mcp.setEnabled': ({ enabled }, { mock }) => setMcpEnabled(mock, enabled),
  'mcp.access.list': (_params, { mock }) => mcpAccessList(mock),
  'mcp.access.set': (params, { mock }) => setMcpAccess(mock, params),
  'mcp.sources.set': ({ source, enabled }, { mock }) => setMcpSource(mock, source, enabled),
  'mcp.rotateToken': () => null,
  'mcp.snippets': () => mcpSnippets(),
  'mcp.activity.list': ({ limit }, { mock }) => mcpActivity(mock, limit),
});
