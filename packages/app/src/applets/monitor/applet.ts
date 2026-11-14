import { Activity } from '@lucide/vue';

import { defineApplet } from '#app/shell/types';

// The monitor applet (monitor applet design §5): watch a saved Server's health, services, logs, errors and updates
// over SSH, installing nothing. Its features live in ./features/ (spec 03 §5): the overview, a server's page, and its
// Settings page. Rail order: after deploy (5).
export default defineApplet({
  id: 'monitor',
  title: 'monitor.title',
  icon: Activity,
  order: 6,
});
