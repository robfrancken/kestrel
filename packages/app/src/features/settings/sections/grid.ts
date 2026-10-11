import type { SettingsSectionDefinition } from '../../../shell/types';

// Data grid (WP 2.7 item 3), with the query limits that decide what the grid receives.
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
    'query.stopOnError',
    'query.statementTimeoutSeconds',
  ],
};
