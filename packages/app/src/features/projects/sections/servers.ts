import type { SettingsSectionDefinition } from '../../../shell/types';

// Settings → Servers (suite integration §5.4), behind `labs.projects` like the rest of the Projects UI.
export const serversSection: SettingsSectionDefinition = {
  id: 'servers',
  title: 'projects.servers.title',
  order: 55,
  when: (settings) => settings['labs.projects'],
  component: () => import('../components/ServersSection.vue'),
};
