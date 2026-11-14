import { FilePen, ScanSearch } from '@lucide/vue';

import { FIX_THROUGH_APP_COMMAND, INSPECT_ROW_COMMAND } from '#app/shared/through-app';
import { defineFeature, type FeatureContext } from '#app/shell/types';
import {
  fixThroughApp,
  inspectRowAsModel,
  type FixThroughAppArgs,
  type InspectRowArgs,
} from './composables/handoff';

// Workflows #3 and #4 (suite principles §5.3): "Open this row as a model" and "Fix this through the app". The table
// browser and query results send them (`#app/shared/through-app`); this feature receives them and hands a scratchpad
// to the code applet. Neither is a link (the catalogue's `link: false`), and neither is in the palette: they need a row.

let feature: FeatureContext | null = null;

export default defineFeature({
  id: 'through-app',
  commands: [
    {
      id: INSPECT_ROW_COMMAND,
      title: 'throughApp.command.inspectRowAsModel',
      category: 'throughApp.category',
      icon: ScanSearch,
      palette: false,
      handoff: { kinds: [] },
      run: (args) => (feature ? inspectRowAsModel(feature, args as InspectRowArgs) : undefined),
    },
    {
      id: FIX_THROUGH_APP_COMMAND,
      title: 'throughApp.command.fixThroughApp',
      category: 'throughApp.category',
      icon: FilePen,
      palette: false,
      handoff: { kinds: [] },
      run: (args) => (feature ? fixThroughApp(feature, args as FixThroughAppArgs) : undefined),
    },
  ],
  setup(ctx) {
    feature = ctx;
    return () => {
      feature = null;
    };
  },
});
