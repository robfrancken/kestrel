import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Agents (WP 5.18 plan §3.8), after Network (75). It edits the agent limits itself (#448 added the third).
export const agentsSection: SettingsSectionDefinition = {
  id: 'mcp',
  title: 'mcp.settings.title',
  order: 78,
  group: 'ai',
  keys: ['mcp.maxRows', 'mcp.timeoutSeconds', 'mcp.writeRowsMax'],
  component: () => import('../components/AgentsSection.vue'),
};
