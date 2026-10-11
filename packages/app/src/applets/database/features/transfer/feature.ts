import { ftError, type ExportSource, type ObjectRef } from '@suite/contracts';
import { ArchiveRestore, DatabaseBackup, Download, FileCode, ListChecks, Upload } from '@lucide/vue';

import { defineFeature, type FeatureContext } from '../../../../shell/types';
import { listenForJobs } from './composables/job-events';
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

/** The connection a command works on: the one it was given, else the active one. */
function connectionOf(given: string | undefined): string {
  const id = given ?? transferContext().context.get('connection.id');
  if (!id) throw ftError('INVALID_INPUT', 'Open a connection first');
  return id;
}

const hasConnection = (c: { 'connection.id': string | null }): boolean => c['connection.id'] !== null;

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
    {
      id: 'transfer.importCsv',
      title: 'transfer.command.importCsv',
      category: 'transfer.category',
      icon: Upload,
      when: hasConnection,
      run: (args) => {
        const ref = (args as { ref?: ObjectRef } | undefined)?.ref ?? null;
        useTransferUiStore().open({ kind: 'importCsv', connectionId: connectionOf(ref?.connectionId), ref });
      },
    },
    {
      id: 'transfer.runSqlFile',
      title: 'transfer.command.runSqlFile',
      category: 'transfer.category',
      icon: FileCode,
      when: hasConnection,
      run: (args) => {
        const given = (args as { connectionId?: string } | undefined)?.connectionId;
        useTransferUiStore().open({ kind: 'runSqlFile', connectionId: connectionOf(given) });
      },
    },
    {
      id: 'transfer.backup',
      title: 'transfer.command.backup',
      category: 'transfer.category',
      icon: DatabaseBackup,
      when: hasConnection,
      run: (args) => {
        const given = (args as { connectionId?: string } | undefined)?.connectionId;
        useTransferUiStore().open({ kind: 'backup', connectionId: connectionOf(given) });
      },
    },
    {
      id: 'transfer.restore',
      title: 'transfer.command.restore',
      category: 'transfer.category',
      icon: ArchiveRestore,
      when: hasConnection,
      run: (args) => {
        const given = (args as { connectionId?: string } | undefined)?.connectionId;
        useTransferUiStore().open({ kind: 'restore', connectionId: connectionOf(given) });
      },
    },
  ],
  panels: [
    {
      id: 'jobs',
      location: 'bottom',
      title: 'transfer.jobs.title',
      icon: ListChecks,
      order: 20,
      component: () => import('./components/JobsPanel.vue'),
    },
  ],
  statusBarItems: [
    {
      id: 'transfer.jobs',
      align: 'right',
      order: 900,
      component: () => import('./components/JobsStatus.vue'),
    },
    {
      id: 'transfer.overlay',
      align: 'right',
      order: 1001,
      component: () => import('./components/TransferOverlay.vue'),
    },
  ],
  settingsSections: [
    { id: 'transfer', title: 'transfer.settings.title', order: 55, keys: ['transfer.toolPaths'] },
  ],
  setup(ctx) {
    shared = ctx;
    const stopJobs = listenForJobs(ctx);
    return () => {
      stopJobs();
      useTransferUiStore().close();
      if (shared === ctx) shared = null;
    };
  },
});
