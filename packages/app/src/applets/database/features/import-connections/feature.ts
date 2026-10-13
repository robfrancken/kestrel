import { useConnectionsStore } from '../../../../shell/stores/connections';
import { ICONS } from '../../../../shared/icons';
import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { closeWizard, openWizard, type WizardContext } from './composables/wizard-host';

// Import connections from other apps (WP 2.8): TablePlus, DBeaver, Beekeeper Studio and Sequel Ace. The connections
// feature shows "Import from other apps…" on the welcome view when this command exists.

let context: WizardContext | null = null;

export default defineFeature({
  id: 'import-connections',
  commands: [
    {
      id: 'connections.importExternal',
      title: 'import-connections.command',
      category: 'import-connections.category',
      icon: ICONS.import,
      run: () => (context ? openWizard(context) : undefined),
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
