import type { SettingsSectionDefinition } from '#app/shell/types';

// Settings → Servers (suite integration §5.4), behind `labs.projects` like the rest of the Projects UI.
export const serversSection: SettingsSectionDefinition = {
  id: 'servers',
  title: 'projects.servers.title',
  order: 55,
  group: 'projects',
  when: (settings) => settings['labs.projects'],
  component: () => import('../components/ServersSection.vue'),
  actions: () => import('../components/ServersActions.vue'),
};
