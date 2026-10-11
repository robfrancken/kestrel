import { ftError, type ExportSource } from '@suite/contracts';
import { Download } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { useTransferUiStore } from './stores/ui';

// WP 2.5 item 6: export, CSV import, SQL files, backup and restore, and the jobs they run (XFER-1–4). The core does
// the work (2.5a); this feature collects the choices, asks for confirmation through `executionConfirm` and shows
// the jobs.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
export function transferContext(): FeatureContext {
  if (!shared) throw ftError('INTERNAL', 'The transfer feature is not set up');
  return shared;
}

export default defineFeature({
  id: 'transfer',
  commands: [
    {
      id: 'transfer.export',
      title: 'transfer.command.export',
      category: 'transfer.category',
      icon: Download,
      palette: false,
      run: (args) => {
        const source = (args as { source?: ExportSource } | undefined)?.source;
        if (!source) throw ftError('INVALID_INPUT', 'Nothing to export was given');
        useTransferUiStore().open({ kind: 'export', source });
      },
    },
  ],
  statusBarItems: [
    {
      id: 'transfer.overlay',
      align: 'right',
      order: 1001,
      component: () => import('./components/TransferOverlay.vue'),
    },
  ],
  setup(ctx) {
    shared = ctx;
    return () => {
      useTransferUiStore().close();
      if (shared === ctx) shared = null;
    };
  },
});
