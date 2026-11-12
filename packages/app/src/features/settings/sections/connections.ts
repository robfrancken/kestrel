import type { SettingsSectionDefinition } from '#app/shell/types';

// Connections (WP 2.7 item 3): first on {applet.database}'s settings page.
export const connectionsSection: SettingsSectionDefinition = {
  id: 'connections',
  title: 'settings.section.connections',
  order: 40,
  applet: 'database',
  keys: ['connections.connectTimeoutSeconds', 'connections.sshKeepaliveSeconds', 'connections.maxSessions'],
  more: ['connections.sshKeepaliveSeconds', 'connections.maxSessions'],
};
