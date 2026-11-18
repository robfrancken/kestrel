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

// Cloud tools (WP 5.19): the programs a cloud tunnel or sign-in runs, right after Connections. Each is a path field
// with Choose… and Detect; empty finds the tool for you. A section of its own, so Connections' "More" fold stays in
// Connections' card.
export const cloudToolsSection: SettingsSectionDefinition = {
  id: 'cloudTools',
  title: 'settings.section.cloudTools',
  order: 41,
  applet: 'database',
  keys: [
    'connections.awsCliPath',
    'connections.ssmPluginPath',
    'connections.kubectlPath',
    'connections.azCliPath',
    'connections.cloudSqlProxyPath',
  ],
};
