import { brand } from '@suite/brand';
import { toSuiteError, type ConnectionConfig, type ConnectionGroup } from '@suite/contracts';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import type { FeatureContext } from '#app/shell/types';
import { planConnectionMove, planGroupMove, type DropPosition } from '../stores/tree';

// The welcome view's actions on saved connections and groups. Every change goes through the core, then the shell's
// connections store is refreshed (or updated optimistically, for moves, and put back if the core says no).

const FILE_FILTERS = [{ name: `${brand.name} connections`, extensions: ['json'] }];

export function connectionActions(ctx: FeatureContext) {
  const store = useConnectionsStore();
  const t = (key: string, params?: Record<string, unknown>): string => ctx.i18n.t(key, params);
  const refresh = (): Promise<void> => store.refresh(ctx.core);
  const failed = (title: string, error: unknown): void =>
    ctx.toasts.show({ kind: 'error', title, description: errorText(toSuiteError(error), ctx.i18n) });

  /** Runs a core change; a failure becomes an error toast. */
  async function attempt(title: string, work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      failed(title, error);
    }
  }

  const nextGroupOrder = (parentId: string | null): number =>
    Math.max(-1, ...store.groups.filter((g) => g.parentId === parentId).map((g) => g.order)) + 1;

  // Without native dialogs (browser mock mode) a file is named by typing its path. The desktop dialogs grant the core
  // the file the user picks, and only that one (ROB-99).
  async function pickSavePath(): Promise<string | null> {
    if (ctx.platform.isElectron)
      return ctx.platform.saveFile({
        title: t('connections.file.exportTitle'),
        defaultPath: 'connections.json',
        filters: FILE_FILTERS,
        grant: true,
      });
    return ctx.dialogs.prompt({
      title: t('connections.file.exportTitle'),
      label: t('connections.file.path'),
      confirmLabel: t('connections.file.exportConfirm'),
      initial: 'connections.json',
    });
  }

  async function pickOpenPath(): Promise<string | null> {
    if (ctx.platform.isElectron)
      return (
        (
          await ctx.platform.openFile({
            title: t('connections.file.importTitle'),
            filters: FILE_FILTERS,
            grant: 'import',
          })
        )?.[0] ?? null
      );
    return ctx.dialogs.prompt({
      title: t('connections.file.importTitle'),
      label: t('connections.file.path'),
      confirmLabel: t('connections.file.importConfirm'),
    });
  }

  return {
    refresh,

    async newGroup(parentId: string | null = null): Promise<void> {
      const name = (
        await ctx.dialogs.prompt({
          title: t('connections.group.newTitle'),
          label: t('connections.group.name'),
          confirmLabel: t('connections.group.newConfirm'),
        })
      )?.trim();
      if (!name) return;
      await attempt(t('connections.group.saveFailed'), async () => {
        await ctx.core.groups.save({
          group: { name, parentId, order: nextGroupOrder(parentId), collapsed: false },
        });
        await refresh();
      });
    },

    async renameGroup(group: ConnectionGroup): Promise<void> {
      const name = (
        await ctx.dialogs.prompt({
          title: t('connections.group.renameTitle'),
          label: t('connections.group.name'),
          initial: group.name,
          confirmLabel: t('connections.group.renameConfirm'),
        })
      )?.trim();
      if (!name || name === group.name) return;
      await attempt(t('connections.group.saveFailed'), async () => {
        await ctx.core.groups.save({ group: { ...group, name } });
        await refresh();
      });
    },

    async deleteGroup(group: ConnectionGroup): Promise<void> {
      const ok = await ctx.dialogs.confirm({
        title: t('connections.group.deleteTitle'),
        message: t('connections.group.deleteMessage', { name: group.name }),
        confirmLabel: t('connections.group.deleteConfirm'),
        destructive: true,
      });
      if (!ok) return;
      await attempt(t('connections.group.deleteFailed'), async () => {
        await ctx.core.groups.delete({ id: group.id, moveChildrenTo: group.parentId });
        await refresh();
      });
    },

    async duplicate(id: string): Promise<void> {
      await attempt(t('connections.tree.duplicateFailed'), async () => {
        store.upsert(await ctx.core.connections.duplicate({ id }));
      });
    },

    async remove(connection: ConnectionConfig): Promise<void> {
      const ok = await ctx.dialogs.confirm({
        title: t('connections.tree.deleteTitle'),
        message: t('connections.tree.deleteMessage', {
          name: connection.name,
          environment: t(`shell.environment.${connection.environment}`),
        }),
        confirmLabel: t('connections.tree.deleteConfirm'),
        destructive: true,
      });
      if (!ok) return;
      await attempt(t('connections.tree.deleteFailed'), async () => {
        await ctx.core.connections.delete({ id: connection.id });
        await refresh();
      });
    },

    async exportFile(ids: string[]): Promise<void> {
      const filePath = await pickSavePath();
      if (!filePath) return;
      await attempt(t('connections.file.exportFailed'), async () => {
        const { count } = await ctx.core.connections.exportFile({ ids, filePath });
        ctx.toasts.show({
          kind: 'success',
          title: count === 1 ? t('connections.file.exportedOne') : t('connections.file.exported', { count }),
          description: t('connections.file.noSecrets'),
        });
      });
    },

    async importFile(): Promise<void> {
      const filePath = await pickOpenPath();
      if (!filePath) return;
      await attempt(t('connections.file.importFailed'), async () => {
        const { imported, skipped } = await ctx.core.connections.importFile({ filePath });
        await refresh();
        ctx.toasts.show({
          kind: skipped.length > 0 ? 'warning' : 'success',
          title:
            imported.length === 1
              ? t('connections.file.importedOne')
              : t('connections.file.imported', { count: imported.length }),
          ...(skipped.length > 0
            ? {
                description: skipped
                  .map((s) => t('connections.file.skipped', { name: s.name, reason: s.reason }))
                  .join('\n'),
              }
            : {}),
        });
      });
    },

    /** One atomic `connections.move`; the tree changes at once and goes back if the core refuses. */
    async moveConnection(
      id: string,
      target: { kind: 'group' | 'connection'; id: string },
      position: DropPosition,
    ): Promise<void> {
      const items = planConnectionMove(store.connections, id, target, position);
      if (!items) return;
      const before = store.connections;
      const changes = new Map(items.map((item) => [item.id, item]));
      store.connections = before.map((c) => {
        const change = changes.get(c.id);
        return change ? { ...c, groupId: change.groupId, order: change.order } : c;
      });
      try {
        await ctx.core.connections.move({ items });
      } catch (error) {
        store.connections = before;
        failed(t('connections.tree.moveFailed'), error);
      }
    },

    async moveGroup(id: string, targetId: string, position: DropPosition): Promise<void> {
      const items = planGroupMove(store.groups, id, targetId, position);
      if (!items) return;
      const before = store.groups;
      const changes = new Map(items.map((item) => [item.id, item]));
      store.groups = before.map((g) => {
        const change = changes.get(g.id);
        return change ? { ...g, parentId: change.parentId, order: change.order } : g;
      });
      try {
        await ctx.core.groups.reorder({ items });
      } catch (error) {
        store.groups = before;
        failed(t('connections.tree.moveFailed'), error);
      }
    },
  };
}

export type ConnectionActions = ReturnType<typeof connectionActions>;
