import type { SettingsSectionDefinition } from '../../../shell/types';

// Data grid (WP 2.7 item 3), with the result limit that decides what the grid receives.
export const gridSection: SettingsSectionDefinition = {
  id: 'grid',
  title: 'settings.section.grid',
  order: 30,
  keys: [
    'grid.fontFamily',
    'grid.fontSize',
    'grid.nullText',
    'grid.pageSize',
    'grid.rowNumbers',
    'grid.alternateRows',
    'query.maxResultRows',
  ],
};
