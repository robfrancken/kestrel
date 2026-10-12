import { PanelRight } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '../../../../shell/types';

// The row detail panel (WP 2.2 item 9, DATA-8): the active row of whichever grid published one through the shell's
// `activeRow` service, as a form with an editor per column kind. Edits go back through `ActiveRow.setValue`, so
// they land in that grid's staged edits; this feature knows nothing about tables.

export const PANEL_ID = 'rowDetail';

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'row-detail',
  panels: [
    {
      id: PANEL_ID,
      location: 'right',
      title: 'rowDetail.panel.title',
      icon: PanelRight,
      order: 0,
      component: () => import('./components/RowDetailPanel.vue'),
    },
  ],
  commands: [
    {
      id: 'rowDetail.toggle',
      title: 'rowDetail.command.toggle',
      category: 'rowDetail.category',
      keybinding: { key: 'Mod+Shift+D' },
      run: () => feature?.panels.toggle(PANEL_ID),
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
