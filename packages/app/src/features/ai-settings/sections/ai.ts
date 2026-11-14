import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → AI (WP 5.16 plan §3.8), before Agents (78). It edits the AI limits itself.
export const aiSection: SettingsSectionDefinition = {
  id: 'ai',
  title: 'ai-settings.settings.title',
  order: 77,
  group: 'ai',
  keys: ['ai.maxContextTokens', 'ai.maxOutputTokens'],
  component: () => import('../components/AiSection.vue'),
};
