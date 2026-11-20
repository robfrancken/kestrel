import { Globe } from '@lucide/vue';

import { defineApplet } from '#app/shell/types';

// The sites applet (local sites design §11): a Project's site run from {brand}, on a loopback port, with its logs. Its
// one feature, the manager, lives in ./features/ (spec 03 §5). Rail order 3, after code (coordinator, 2026-10-20).
export default defineApplet({
  id: 'sites',
  title: 'sites.title',
  // Its own menu while it is on screen (hunt 5, design question 3).
  menuTitle: 'sites.menuTitle',
  icon: Globe,
  order: 3,
});
