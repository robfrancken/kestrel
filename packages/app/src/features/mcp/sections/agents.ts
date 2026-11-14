import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Agents (WP 5.18 plan §3.8), after Network (75). It edits the agent limits itself (#448 added the third),
// and whether the monitor's tools answer on this computer (server observability, item 4).
export const agentsSection: SettingsSectionDefinition = {
  id: 'mcp',
  title: 'mcp.settings.title',
  order: 78,
  group: 'ai',
  keys: ['mcp.maxRows', 'mcp.timeoutSeconds', 'mcp.writeRowsMax', 'mcp.monitor'],
  component: () => import('../components/AgentsSection.vue'),
};
