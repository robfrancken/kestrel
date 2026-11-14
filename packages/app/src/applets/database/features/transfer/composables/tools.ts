import { toSuiteError, type EngineId, type SuiteError, type ToolStatus } from '@suite/contracts';
import { shallowRef, type ShallowRef } from 'vue';

import { useSettingsStore } from '#app/shell/stores/settings';
import type { FeatureContext } from '#app/shell/types';

// The engines' own backup and restore tools (WP 2.5 item 5): which one each job needs, whether it was found, and
// "set path…", which writes `transfer.toolPaths` and asks the core again.

const BACKUP_TOOLS: Partial<Record<EngineId, string[]>> = {
  postgres: ['pg_dump'],
  mysql: ['mysqldump'],
  mariadb: ['mariadb-dump', 'mysqldump'],
  sqlite: [],
};

/** Any one of these will do. SQLite needs none. */
export function backupTools(engine: EngineId | null): string[] {
  return (engine && BACKUP_TOOLS[engine]) ?? [];
}

export function restoreTools(engine: EngineId | null, plain: boolean): string[] {
  switch (engine) {
    case 'postgres':
      return plain ? ['psql'] : ['pg_restore'];
    case 'mysql':
      return ['mysql'];
    case 'mariadb':
      return ['mariadb', 'mysql'];
    default:
      return [];
  }
}

/** A usable tool among `needed`: found, and not known to be too old for the server. */
export function toolReady(tools: readonly ToolStatus[], needed: readonly string[]): boolean {
  return (
    needed.length === 0 ||
    needed.some((name) => tools.some((t) => t.name === name && t.path !== null && t.compatible !== false))
  );
}

/**
 * Why no tool among `needed` is usable, for the dialog's alert: the first one found that doesn't suit the server
 * (with the core's note), else none was found (#76).
 */
export function toolProblem(
  tools: readonly ToolStatus[],
  needed: readonly string[],
): { kind: 'missing'; note: string } | { kind: 'unsuitable'; name: string; note: string } {
  const found = tools.find((t) => needed.includes(t.name) && t.path !== null && t.compatible === false);
  if (found) return { kind: 'unsuitable', name: found.name, note: found.note ?? '' };
  // A configured tool the user declined to run shows as not found, with the core's reason as its note (ROB-121).
  const noted = tools.find((t) => needed.includes(t.name) && t.path === null && t.note);
  return { kind: 'missing', note: noted?.note ?? '' };
}

export interface Tools {
  tools: ShallowRef<ToolStatus[]>;
  loading: ShallowRef<boolean>;
  error: ShallowRef<SuiteError | null>;
  load(): Promise<void>;
  setPath(name: string): Promise<void>;
}

export function useTools(ctx: FeatureContext, connectionId: () => string | null): Tools {
  const settings = useSettingsStore();
  const tools = shallowRef<ToolStatus[]>([]);
  const loading = shallowRef(false);
  const error = shallowRef<SuiteError | null>(null);

  async function load(): Promise<void> {
    const id = connectionId();
    if (!id) return;
    loading.value = true;
    error.value = null;
    try {
      tools.value = await ctx.core.transfer.tools({ connectionId: id });
    } catch (e) {
      error.value = toSuiteError(e);
    } finally {
      loading.value = false;
    }
  }

  async function setPath(name: string): Promise<void> {
    const title = ctx.i18n.t('transfer.tools.choose', { name });
    // Under Electron, null means the user cancelled the picker. In browser mode there is no picker: the path is typed.
    const picked = ctx.platform.isElectron
      ? (await ctx.platform.openFile({ title }))?.[0]
      : await ctx.dialogs.prompt({
          title,
          label: ctx.i18n.t('transfer.tools.pathLabel', { name }),
          confirmLabel: ctx.i18n.t('transfer.tools.chooseConfirm'),
        });
    const path = picked?.trim();
    if (!path) return;
    try {
      await settings.set('transfer.toolPaths', { ...settings.get('transfer.toolPaths'), [name]: path });
    } catch (e) {
      error.value = toSuiteError(e);
      return;
    }
    await load();
  }

  return { tools, loading, error, load, setPath };
}
