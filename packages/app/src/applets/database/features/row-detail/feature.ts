import { PanelRight } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '#app/shell/types';
import { focusRequested } from './focus';

// The row detail panel (WP 2.2 item 9, DATA-8): the active row of whichever grid published one through the shell's
// `activeRow` service, as a form with an editor per column kind. Edits go back through `ActiveRow.setValue`, so
// they land in that grid's staged edits; this feature knows nothing about tables. With `ActiveRow.bulk` (database
// 1.x §4.1, DATA-14) it edits every selected row together.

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
    {
      // Database 1.x §4.1: Edit N rows… in a grid's menu, and the palette. Opens the panel on the first field.
      id: 'rowDetail.show',
      title: 'rowDetail.command.show',
      category: 'rowDetail.category',
      run: () => {
        if (!feature) return;
        focusRequested.value = true;
        if (feature.panels.active('right') !== PANEL_ID) feature.panels.open(PANEL_ID);
      },
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
