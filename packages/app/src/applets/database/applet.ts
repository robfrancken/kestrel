import { Database } from '@lucide/vue';

import { defineApplet } from '../../shell/types';

// The database applet (spec 00 §1.1): the first applet. Its features live in ./features/ (spec 03 §5).
export default defineApplet({
  id: 'database',
  title: 'database.title',
  icon: Database,
  order: 1,
});
