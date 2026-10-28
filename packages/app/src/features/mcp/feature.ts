import { defineFeature } from '#app/shell/types';
import { agentsSection } from './sections/agents';

// The suite MCP server's settings (WP 5.18 plan §3.8): a suite-wide feature contributing one settings section.
export default defineFeature({
  id: 'mcp',
  settingsSections: [agentsSection],
});
