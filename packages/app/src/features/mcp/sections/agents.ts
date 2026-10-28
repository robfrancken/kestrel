import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Agents (WP 5.18 plan §3.8), after Network (75). It edits the two agent limits itself.
export const agentsSection: SettingsSectionDefinition = {
  id: 'mcp',
  title: 'mcp.settings.title',
  order: 78,
  keys: ['mcp.maxRows', 'mcp.timeoutSeconds'],
  component: () => import('../components/AgentsSection.vue'),
};
