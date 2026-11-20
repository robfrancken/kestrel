import { Rocket } from '@lucide/vue';

import { defineApplet } from '#app/shell/types';

// The deploy applet (deploy applet design §4.1): a Project environment deployed to its linked Server, watched, cancelled
// and rolled back. Its one feature, deploys, lives in ./features/ (spec 03 §5). Rail order 5, after review
// (coordinator, 2026-10-20).
export default defineApplet({
  id: 'deploy',
  title: 'deploy.title',
  // Its own menu while it is on screen (hunt 5, design question 3).
  menuTitle: 'deploy.menuTitle',
  icon: Rocket,
  order: 5,
});
