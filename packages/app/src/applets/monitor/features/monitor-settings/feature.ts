import { defineFeature } from '#app/shell/types';

// Settings → Tools → {applet.monitor} (monitor applet design §5.4): one page, its sections in the "On this page" line.
// Checking is schema-driven, with the rarely changed limits under More; Notifications writes the rules as sentences
// with their thresholds, and the rate limit under More; Logs names its access-line choices in its own words (the
// generic option words read "Always" and "Never" for `all` and `none`); Vulnerability data (Phase 2) names each feed's
// host and what it sends; Alert channels (Phase 3) lists each server's watcher and opens its sheet; Data deletes every
// server's local data.

export default defineFeature({
  id: 'monitor-settings',
  settingsSections: [
    {
      id: 'monitor',
      title: 'monitor.settings.checking',
      order: 86,
      keys: [
        'monitor.focusedSeconds',
        'monitor.backgroundMinutes',
        'monitor.concurrency',
        'monitor.maxSessions',
      ],
      more: ['monitor.concurrency', 'monitor.maxSessions'],
    },
    {
      id: 'monitor-rules',
      title: 'monitor.settings.notifications',
      order: 87,
      keys: ['monitor.rules', 'monitor.notifications.perServerPerHour'],
      component: () => import('./components/RulesSection.vue'),
    },
    {
      id: 'monitor-logs',
      title: 'monitor.settings.logs',
      order: 88,
      keys: ['monitor.logs.retentionDays', 'monitor.logs.maxMiB', 'monitor.logs.accessLines'],
      component: () => import('./components/LogsSection.vue'),
    },
    {
      id: 'monitor-vulns',
      title: 'monitor.settings.vulnerabilityData',
      order: 88.5,
      keys: [
        'monitor.vulnerabilityData',
        'monitor.endOfLifeData',
        'monitor.vulns.source',
        'monitor.vulns.osFixableOnly',
        'monitor.vulns.alertDev',
      ],
      component: () => import('./components/VulnDataSection.vue'),
    },
    {
      id: 'monitor-channels',
      title: 'monitor.settings.channels',
      order: 88.7,
      component: () => import('./components/ChannelsSection.vue'),
    },
    {
      id: 'monitor-data',
      title: 'monitor.settings.data',
      order: 89,
      component: () => import('./components/DataSection.vue'),
    },
  ],
});
