import { suiteError, type ExportSource, type ObjectKind, type ObjectRef } from '@suite/contracts';
import { ArchiveRestore, DatabaseBackup, Download } from '@lucide/vue';

import { defineFeature, type FeatureContext, type MenuContext, type TabOf } from '#app/shell/types';
import { ICONS } from '#app/shared/icons';
import { listenForJobs } from './composables/job-events';
import { useTransferUiStore } from './stores/ui';
import { IMPORT_TAB, type ImportPayload } from './types';

// WP 2.5 item 6: export, CSV import, SQL files, backup and restore, and the jobs they run (XFER-1–4). The core does
// the work (2.5a); this feature collects the choices, asks for confirmation through `executionConfirm` and shows
// the jobs. The import is a page in its own tab (UI-15); the others are dialogs.

let shared: FeatureContext | null = null;
/** The feature context `setup` received; commands run outside components. */
export function transferContext(): FeatureContext {
  if (!shared) throw suiteError('INTERNAL', 'The transfer feature is not set up');
  return shared;
}

/** The connection a command works on: the one it was given, else the active one. */
function connectionOf(given: string | undefined): string {
  const id = given ?? transferContext().context.get('connection.id');
  if (!id) throw suiteError('INVALID_INPUT', 'Open a connection first');
  return id;
}

/** Opens the import page for `ref` (or for no table yet), or shows the one already open for it. */
function openImport(ref: ObjectRef | null): void {
  const ctx = transferContext();
  const connectionId = connectionOf(ref?.connectionId);
  const same = (tab: { type: string; connectionId: string | null; payload: unknown }): boolean =>
    tab.type === IMPORT_TAB &&
    tab.connectionId === connectionId &&
    JSON.stringify((tab.payload as ImportPayload).ref) === JSON.stringify(ref);
  const existing = ctx.tabs.find(same);
  if (existing) {
    ctx.tabs.open(existing, { replaceId: existing.id, activate: true });
    return;
  }
  const payload: ImportPayload = { ref: ref ? { ...ref } : null };
  ctx.tabs.open(
    { type: IMPORT_TAB, title: ctx.i18n.t('transfer.import.page.tab'), connectionId, pinned: false, payload },
    { activate: true },
  );
}

/**
 * The connection a backup or restore works on, open in this window. A connection list row names one that isn't, so it
 * opens first, through the connections feature (its progress, prompts and errors). Null when that open failed or was
 * cancelled: the connections feature has said why.
 */
async function openHere(given: string | undefined): Promise<string | null> {
  const { commands, context } = transferContext();
  const id = connectionOf(given);
  if (id === context.get('connection.id') || !commands.exists('connections.open')) return id;
  return (await commands.execute('connections.open', { connectionId: id })) === false ? null : id;
}

type DatabaseArgs = { connectionId?: string; database?: string | null } | undefined;

/**
 * Back up… or Restore… (XFER-4) on the connection and database a menu names, else the window's connection. They run
 * from the connection list, where no connection is open, so they have no `when`: from the palette there, they say how
 * to pick one.
 */
const openDialog =
  (kind: 'backup' | 'restore') =>
  async (args: unknown): Promise<void> => {
    const given = args as DatabaseArgs;
    const { context, toasts, i18n } = transferContext();
    if (!given?.connectionId && context.get('connection.id') === null) {
      const action = i18n.t(`transfer.command.${kind}`);
      toasts.show({ kind: 'info', title: i18n.t('transfer.openFirst', { action }) });
      return;
    }
    const connectionId = await openHere(given?.connectionId);
    if (connectionId) useTransferUiStore().open({ kind, connectionId, database: given?.database });
  };

const hasConnection = (c: { 'connection.id': string | null }): boolean => c['connection.id'] !== null;

/** Objects whose rows can be exported. */
const ROW_SOURCES: readonly ObjectKind[] = ['table', 'view', 'materializedView', 'foreignTable', 'partition'];

const targetRef = (c: MenuContext): ObjectRef | null => c.target?.ref ?? null;
const exportable = (c: MenuContext): boolean => ROW_SOURCES.includes(targetRef(c)?.kind ?? 'database');
/** An import can't write on a read-only connection: the menu says so up front (hunt 8 D6). */
const importBlocked = (c: MenuContext): string | null =>
  c['safety.level'] === 'readOnly' ? 'transfer.menu.readOnly' : null;
const severalRefs = (c: MenuContext): ObjectRef[] =>
  (c.target?.refs?.length ?? 0) > 1 ? (c.target?.refs ?? []) : [];
const severalExportable = (c: MenuContext): boolean => {
  const refs = severalRefs(c);
  return refs.length > 1 && refs.every((ref) => ROW_SOURCES.includes(ref.kind));
};
const tableSource = (c: MenuContext): { source: ExportSource } | undefined => {
  const ref = targetRef(c);
  return ref
    ? { source: { kind: 'table', ref, filters: c.target?.filters ?? null, sort: c.target?.sort ?? [] } }
    : undefined;
};

/** The result a result toolbar names, when it names one; otherwise the toolbar adds `resultId` to the args itself. A
 *  query result with commits laid over it exports the rows from before them: the dialog says so. */
const resultSource = (c: MenuContext): { source?: ExportSource; committed?: true } => ({
  ...(c.target?.resultId ? { source: { kind: 'result' as const, resultId: c.target.resultId } } : {}),
  ...(c.target?.committed ? { committed: true as const } : {}),
});

const onConnection = (c: MenuContext): { connectionId: string } | undefined =>
  c['connection.id'] ? { connectionId: c['connection.id'] } : undefined;

/** A database node, or a schema node on Postgres: the backup dialog takes no schema, so it works on its database. */
const databaseNode = (c: MenuContext): boolean => {
  const kind = targetRef(c)?.kind;
  return kind === 'database' || (kind === 'schema' && c['connection.engine'] === 'postgres');
};
const nodeDatabase = (c: MenuContext): DatabaseArgs => {
  const ref = targetRef(c);
  return ref ? { connectionId: ref.connectionId, database: ref.database } : undefined;
};

/** A connection list row (connectionContext), open or not. */
const listedConnection = (c: MenuContext): { connectionId: string } | undefined =>
  c.target?.connectionId ? { connectionId: c.target.connectionId } : undefined;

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
        const given = args as { source?: ExportSource; resultId?: string; committed?: boolean } | undefined;
        const source: ExportSource | undefined =
          given?.source ?? (given?.resultId ? { kind: 'result', resultId: given.resultId } : undefined);
        if (!source) throw suiteError('INVALID_INPUT', 'Nothing to export was given');
        useTransferUiStore().open({
          kind: 'export',
          source,
          ...(given?.committed ? { committed: true } : {}),
        });
      },
    },
    {
      id: 'transfer.importCsv',
      title: 'transfer.command.importCsv',
      category: 'transfer.category',
      icon: ICONS.import,
      when: hasConnection,
      run: (args) => {
        openImport((args as { ref?: ObjectRef } | undefined)?.ref ?? null);
      },
    },
    {
      id: 'transfer.runSqlFile',
      title: 'transfer.command.runSqlFile',
      category: 'transfer.category',
      icon: ICONS.runSqlFile,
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
      keywords: 'transfer.keywords.backup',
      icon: DatabaseBackup,
      run: openDialog('backup'),
    },
    {
      id: 'transfer.restore',
      title: 'transfer.command.restore',
      category: 'transfer.category',
      keywords: 'transfer.keywords.restore',
      icon: ArchiveRestore,
      run: openDialog('restore'),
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
      disabledReason: importBlocked,
      group: '5-transfer',
      order: 2,
    },
    {
      menu: 'objectContext',
      command: 'transfer.backup',
      args: nodeDatabase,
      when: databaseNode,
      group: '5-transfer',
      order: 3,
    },
    {
      menu: 'objectContext',
      command: 'transfer.restore',
      args: nodeDatabase,
      when: databaseNode,
      group: '5-transfer',
      order: 4,
    },
    {
      menu: 'connectionContext',
      command: 'transfer.backup',
      args: listedConnection,
      when: (c) => listedConnection(c) !== undefined,
      group: '3-transfer',
      order: 1,
    },
    {
      menu: 'connectionContext',
      command: 'transfer.restore',
      args: listedConnection,
      when: (c) => listedConnection(c) !== undefined,
      group: '3-transfer',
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
      args: resultSource,
      when: (c) => Boolean(c.target?.tabId ?? c['tab.id']),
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
  tabTypes: [
    {
      type: IMPORT_TAB,
      component: () => import('./components/import/ImportPage.vue'),
      icon: ICONS.import,
      title: (tab: TabOf<ImportPayload>) => tab.title,
    },
  ],
  panels: [
    {
      id: 'jobs',
      location: 'bottom',
      title: 'transfer.jobs.title',
      icon: ICONS.jobs,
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
