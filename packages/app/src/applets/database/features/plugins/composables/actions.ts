import { isSuiteError, type PluginVersionListing } from '@suite/contracts';
import { shallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { errorText } from '#app/shared/error-text';
import { useConnectionsStore } from '#app/shell/stores/connections';
import { useWorkspaceStore } from '#app/shell/stores/workspace';
import type { FeatureContext } from '#app/shell/types';
import { claimsOf, type DriverRow } from './catalog';
import type { Drivers } from './drivers';

// What the Drivers page's buttons do (WP 5.2 plan §3.5, §3.8, §3.9). The core asks main's trust prompt itself; a
// decline comes back as PROMPT_CANCELLED, which is no error: the page says the core won't ask again until it restarts.
// Uninstall, every rollback, and an update while connections of the driver's engines are open confirm first.

const FILE_FILTERS = (name: string) => [{ name, extensions: ['suitedriver'] }];

export function useDriverActions(ctx: FeatureContext, drivers: Drivers) {
  const { t } = useI18n();
  const connections = useConnectionsStore();
  const workspace = useWorkspaceStore();
  /** Whether the user just declined an install in the trust prompt, for the page's notice. */
  const declined = shallowRef(false);

  const failed = (cause: unknown): void =>
    ctx.toasts.show({
      kind: 'error',
      title: t('plugins.failed'),
      ...(cause instanceof Error ? { description: errorText(cause, ctx.i18n) } : {}),
    });

  /** This window's open connections to any of the driver's engines. */
  function openUsing(row: DriverRow): number {
    const engines = new Set((claimsOf(row)?.engines ?? []).map((e) => e.engine));
    return Object.values(connections.infos).filter(
      (info) =>
        engines.has(info.engine) && (connections.states[info.connectionId]?.state ?? 'closed') !== 'closed',
    ).length;
  }

  const openLine = (count: number): string => t('plugins.confirm.open', { count }, count);

  /** Starts an install the core reports on; a declined trust prompt shows the notice instead of an error. */
  async function begin(
    run: () => Promise<{ installId: string }>,
    first: { id: string | null; version: string | null; total: number },
  ): Promise<void> {
    declined.value = false;
    try {
      const { installId } = await run();
      drivers.started({
        installId,
        ...first,
        step: 'download',
        state: 'running',
        received: 0,
        problem: null,
        detail: null,
      });
    } catch (cause) {
      if (isSuiteError(cause) && cause.code === 'PROMPT_CANCELLED') declined.value = true;
      else failed(cause);
    }
  }

  function install(row: DriverRow, version: PluginVersionListing): Promise<void> {
    return begin(
      () => ctx.core.plugins.install({ id: row.id, version: version.version, windowId: workspace.windowId }),
      { id: row.id, version: version.version, total: version.archive?.size ?? 0 },
    );
  }

  async function update(row: DriverRow, version: string): Promise<void> {
    const open = openUsing(row);
    if (
      open > 0 &&
      !(await ctx.dialogs.confirm({
        title: t('plugins.confirm.updateTitle', { name: row.name, version }),
        message: openLine(open),
        confirmLabel: t('plugins.confirm.update'),
      }))
    )
      return;
    const listed = row.listing?.versions.find((v) => v.version === version);
    await begin(() => ctx.core.plugins.install({ id: row.id, version, windowId: workspace.windowId }), {
      id: row.id,
      version,
      total: listed?.archive?.size ?? 0,
    });
  }

  async function rollback(row: DriverRow, version: string): Promise<void> {
    const open = openUsing(row);
    const confirmed = await ctx.dialogs.confirm({
      title: t('plugins.confirm.rollbackTitle', { name: row.name, version }),
      message: open > 0 ? openLine(open) : t('plugins.confirm.rollbackNone'),
      confirmLabel: t('plugins.confirm.rollback'),
    });
    if (!confirmed) return;
    await ctx.core.plugins
      .rollback({ id: row.id })
      .then(() => drivers.reloadInstalled())
      .catch(failed);
  }

  async function uninstall(row: DriverRow): Promise<void> {
    const open = openUsing(row);
    const confirmed = await ctx.dialogs.confirm({
      title: t('plugins.confirm.uninstallTitle', { name: row.name }),
      message:
        open > 0
          ? t('plugins.confirm.uninstallOpen', { count: open }, open)
          : t('plugins.confirm.uninstallNone'),
      confirmLabel: t('plugins.confirm.uninstall'),
      destructive: true,
    });
    if (!confirmed) return;
    await ctx.core.plugins
      .uninstall({ id: row.id })
      .then(() => drivers.reloadInstalled())
      .catch(failed);
  }

  /**
   * A `.suitedriver` file: main's open dialog grants the core that one file (grant `plugin`, §3.8). A browser has no
   * such dialog, so the path is typed in the shell's prompt instead.
   */
  async function installFile(): Promise<void> {
    const title = t('plugins.file.title');
    const path = ctx.platform.isElectron
      ? ((
          await ctx.platform.openFile({
            title,
            filters: FILE_FILTERS(t('plugins.file.filter')),
            grant: 'plugin',
          })
        )?.[0] ?? null)
      : await ctx.dialogs.prompt({
          title,
          label: t('plugins.file.path'),
          confirmLabel: t('plugins.file.confirm'),
        });
    if (!path) return;
    await begin(() => ctx.core.plugins.installFile({ path, windowId: workspace.windowId }), {
      id: null,
      version: null,
      total: 0,
    });
  }

  async function cancel(installId: string): Promise<void> {
    await ctx.core.plugins.cancelInstall({ installId }).catch(failed);
  }

  return { declined, install, update, rollback, uninstall, installFile, cancel };
}

export type DriverActions = ReturnType<typeof useDriverActions>;
