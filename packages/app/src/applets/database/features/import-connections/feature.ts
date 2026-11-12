import type { ExternalSource, ExternalSourceStatus } from '@suite/contracts';

import { useConnectionsStore } from '#app/shell/stores/connections';
import { ICONS } from '#app/shared/icons';
import { defineFeature, type FeatureContext } from '#app/shell/types';
import { closeWizard, openWizard, type WizardContext } from './composables/wizard-host';

// Import connections from other apps (WP 2.8): TablePlus, DBeaver, Beekeeper Studio and Sequel Ace. The connections
// feature shows "Import from other apps…" on the start page when connections.importExternal exists, and lists the apps
// importConnections.detect finds, each with an Import that opens the wizard at that app.

let context: WizardContext | null = null;

/** One app importConnections.detect reports, named for the user (ROB-130: with its status, and why it's unavailable). */
export interface DetectedApp {
  source: ExternalSource;
  name: string;
  status: ExternalSourceStatus;
  found: boolean;
  count: number | null;
  reason?: string;
}

export default defineFeature({
  id: 'import-connections',
  commands: [
    {
      id: 'connections.importExternal',
      title: 'import-connections.command',
      category: 'import-connections.category',
      icon: ICONS.import,
      // `source` opens the wizard at that app's connections.
      run: (args) =>
        context ? openWizard(context, (args as { source?: ExternalSource } | undefined)?.source) : undefined,
    },
    {
      id: 'importConnections.detect',
      title: 'import-connections.detectCommand',
      category: 'import-connections.category',
      palette: false,
      // A read for Home's welcome too: running it from there mustn't bring this applet to the front.
      global: true,
      run: async (): Promise<DetectedApp[]> => {
        if (!context) return [];
        const { feature } = context;
        const { sources } = await feature.core.connections.external.detect();
        return sources.map(({ source, status, found, count, reason }) => ({
          source,
          name: feature.i18n.t(`import-connections.sources.${source}`),
          status,
          found,
          count,
          ...(reason === undefined ? {} : { reason }),
        }));
      },
    },
  ],
  setup(feature: FeatureContext) {
    const connections = useConnectionsStore();
    context = { feature, refreshConnections: () => connections.refresh(feature.core) };
    return () => {
      closeWizard();
      context = null;
    };
  },
});
