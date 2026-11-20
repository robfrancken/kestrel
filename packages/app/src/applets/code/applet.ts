import { SquareTerminal } from '@lucide/vue';

import { defineApplet } from '#app/shell/types';

// The code applet (run-code design §6): PHP scratchpads run locally, in Docker or on a server. Its one feature,
// the workbench, lives in ./features/ (spec 03 §5).
export default defineApplet({
  id: 'code',
  title: 'code.title',
  // Its own menu while it is on screen (hunt 5, design question 3).
  menuTitle: 'code.menuTitle',
  icon: SquareTerminal,
  order: 2,
});
