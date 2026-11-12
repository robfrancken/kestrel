import type { SettingsSectionDefinition } from '#app/shell/types';

// Data grid (WP 2.7 item 3), with the result limit that decides what the grid receives. On {applet.database}'s
// settings page, after the query parameters (44).
export const gridSection: SettingsSectionDefinition = {
  id: 'grid',
  title: 'settings.section.grid',
  order: 45,
  applet: 'database',
  keys: [
    'grid.fontFamily',
    'grid.fontSize',
    'grid.nullText',
    'grid.pageSize',
    'grid.rowNumbers',
    'grid.alternateRows',
    'query.maxResultRows',
  ],
  // UI design pass §2 (board "Settings · {applet.database}"): how many rows show; how they look folds.
  more: ['grid.fontFamily', 'grid.fontSize', 'grid.nullText', 'grid.rowNumbers', 'grid.alternateRows'],
};
