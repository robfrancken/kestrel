import { ftError, type ExportSource, type ObjectKind, type ObjectRef } from '@suite/contracts';
import { ArchiveRestore, DatabaseBackup, Download, FileCode, ListChecks, Upload } from '@lucide/vue';

import { defineFeature, type FeatureContext, type MenuContext } from '../../../../shell/types';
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

/** Objects whose rows can be exported. */
const ROW_SOURCES: readonly ObjectKind[] = ['table', 'view', 'materializedView', 'foreignTable', 'partition'];

const targetRef = (c: MenuContext): ObjectRef | null => c.target?.ref ?? null;
const exportable = (c: MenuContext): boolean => ROW_SOURCES.includes(targetRef(c)?.kind ?? 'database');
const severalRefs = (c: MenuContext): ObjectRef[] => (c.target?.refs?.length ?? 0) > 1 ? (c.target?.refs ?? []) : [];
const severalExportable = (c: MenuContext): boolean => {
  const refs = severalRefs(c);
  return refs.length > 1 && refs.every((ref) => ROW_SOURCES.includes(ref.kind));
};
const tableSource = (c: MenuContext): { source: ExportSource } | undefined => {
  const ref = targetRef(c);
  return ref ? { source: { kind: 'table', ref, filters: null, sort: [] } } : undefined;
};

/**
 * The result behind a result toolbar: the menu context names only the tab, so the result comes from the shell's
 * active row when it belongs to that tab.
 */
function resultOf(c: MenuContext): string | null {
  const tabId = c.target?.tabId ?? c['tab.id'];
  if (!shared || !tabId) return null;
  const row = shared.services.get('activeRow').get();
  return row?.source === 'result' && row.tabId === tabId ? row.resultId : null;
}

const onConnection = (c: MenuContext): { connectionId: string } | undefined =>
  c['connection.id'] ? { connectionId: c['connection.id'] } : undefined;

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
  menus: [
    {
      menu: 'objectContext',
      command: 'transfer.export',
      args: tableSource,
      when: exportable,
      group: '5-transfer',
      order: 1,
    },
    {
      menu: 'objectContext',
      command: 'transfer.export',
      title: 'transfer.menu.exportSeveral',
      multiple: true,
      args: (c) => ({ source: { kind: 'tables', refs: severalRefs(c) } }),
      when: severalExportable,
      group: '5-transfer',
      order: 1,
    },
    {
      menu: 'objectContext',
      command: 'transfer.importCsv',
      args: (c) => ({ ref: targetRef(c) }),
      when: (c) => targetRef(c)?.kind === 'table',
      group: '5-transfer',
      order: 2,
    },
    {
      menu: 'tableToolbar',
      command: 'transfer.export',
      args: tableSource,
      when: exportable,
      group: '5-transfer',
    },
    {
      menu: 'resultToolbar',
      command: 'transfer.export',
      args: (c) => {
        const resultId = resultOf(c);
        return resultId ? { source: { kind: 'result', resultId } } : undefined;
      },
      when: (c) => resultOf(c) !== null,
      group: '5-transfer',
    },
    {
      menu: 'app.file',
      command: 'transfer.runSqlFile',
      args: onConnection,
      when: hasConnection,
      group: '5-transfer',
      order: 1,
    },
    {
      menu: 'app.file',
      command: 'transfer.backup',
      args: onConnection,
      when: hasConnection,
      group: '5-transfer',
      order: 2,
    },
    {
      menu: 'app.file',
      command: 'transfer.restore',
      args: onConnection,
      when: hasConnection,
      group: '5-transfer',
      order: 3,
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
