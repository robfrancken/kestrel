import type { SettingsSectionDefinition } from '#app/shell/types';

// Connections (WP 2.7 item 3).
export const connectionsSection: SettingsSectionDefinition = {
  id: 'connections',
  title: 'settings.section.connections',
  order: 40,
  keys: ['connections.connectTimeoutSeconds', 'connections.sshKeepaliveSeconds', 'connections.maxSessions'],
};
