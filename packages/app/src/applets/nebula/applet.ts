import { Database } from '@lucide/vue';

import { defineApplet } from '../../shell/types';

// {brand} Nebula, for databases (spec 00 §1.1): the first applet. Its features live in ./features/ (spec 03 §5).
export default defineApplet({
  id: 'nebula',
  title: 'nebula.title',
  icon: Database,
  order: 1,
});
