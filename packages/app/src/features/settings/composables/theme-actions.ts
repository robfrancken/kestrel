import {
  CUSTOM_THEME_PREFIX,
  DEFAULT_THEME_FOR_KIND,
  isSuiteError,
  THEME_GROUPS,
  type ResolvedTheme,
  type ThemeGroup,
  type ThemeFile,
  type ThemeImportResult,
  type ThemeSummary,
} from '@suite/contracts';
import { BUILTIN_THEMES, isBuiltinThemeId } from '@suite/ui-kit/themes';
import { shallowRef, type ShallowRef } from 'vue';
import { useI18n } from 'vue-i18n';

import { activeThemeId } from '#app/services/theme';
import { useShell, useShellInternal } from '#app/shell/use-shell';
import { themeDisplayName, type ThemeOption } from './themes';

// The custom-theme actions of Settings → Appearance (theming design §5): Import VS Code theme… (into the preview dialog),
// New from current…, Open themes folder and Delete theme….

export interface ImportDraft {
  path: string;
  result: ThemeImportResult;
}

export interface ThemeActions {
  /** The import waiting in the preview dialog; null when it is closed. */
  draft: ShallowRef<ImportDraft | null>;
  importTheme(): Promise<void>;
  newFromCurrent(): Promise<void>;
  openFolder(): Promise<void>;
  remove(option: ThemeOption): Promise<void>;
}

/** A custom theme's file name in the themes folder: `custom:midnight` → `midnight.json`. */
export const themeFileName = (id: string): string => `${id.slice(CUSTOM_THEME_PREFIX.length)}.json`;

/** Why a themes.* call failed, for a toast or the import dialog. */
export function describeThemeError(
  error: unknown,
  t: (key: string, params?: Record<string, unknown>) => string,
): string {
  if (!isSuiteError(error)) return error instanceof Error ? error.message : '';
  const reason = error.data?.['reason'];
  if (error.code === 'THEME_INVALID' && typeof reason === 'string')
    return t(`settings.themes.error.${reason}`, { line: error.data?.['line'] ?? '?' });
  if (error.code === 'IO_ERROR') return t('settings.themes.error.io');
  return error.message;
}

const NAME_MAX = 64;
/** How many `-2`, `-3`… names New from current tries before giving up. */
const FREE_NAME_TRIES = 50;

/** A group's colours in the contract's key order, so a written theme file lists them the same way every time. */
function inContractOrder(theme: ResolvedTheme, group: ThemeGroup): Record<string, string> {
  const colours = theme[group] as Record<string, string>;
  return Object.fromEntries(
    THEME_GROUPS[group].keys.flatMap((key) => {
      const colour = colours[key];
      return colour === undefined ? [] : [[key, colour] as const];
    }),
  );
}

export function useThemeActions(): ThemeActions {
  const shell = useShell();
  const internal = useShellInternal();
  const i18n = useI18n();
  const { t } = i18n;
  const { core, platform, toasts } = shell;
  const draft = shallowRef<ImportDraft | null>(null);

  const failed = (title: string, error: unknown): void =>
    toasts.show({ kind: 'error', title, description: describeThemeError(error, t) });

  /** A file path in the themes folder, with the separator the OS uses. */
  const inFolder = (folder: string, id: ThemeSummary['id']): string =>
    `${folder}${platform.platform === 'win32' ? '\\' : '/'}${themeFileName(id)}`;

  async function importTheme(): Promise<void> {
    if (!platform.isElectron) {
      toasts.show({ kind: 'info', title: t('settings.themes.import.browserOnly') });
      return;
    }
    const path = (
      await platform.openFile({
        title: t('settings.themes.import.dialogTitle'),
        filters: [{ name: t('settings.themes.import.filter'), extensions: ['json', 'vsix'] }],
        // The core reads only the file picked here (ROB-99).
        grant: true,
      })
    )?.[0];
    if (path === undefined) return;
    try {
      draft.value = { path, result: await core.themes.import({ path }) };
    } catch (error) {
      failed(t('settings.themes.import.failed'), error);
    }
  }

  /** The theme on screen: the mode's pick, else the default for the mode's kind. */
  async function currentTheme(): Promise<ResolvedTheme> {
    const prefersDark =
      typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const id = activeThemeId(internal.settings.settings, prefersDark);
    try {
      return (await core.themes.get({ id })).theme;
    } catch {
      // A pick the core doesn't have: the window shows the default of the kind it is in.
      const kind = document.documentElement.classList.contains('dark') ? 'dark' : 'light';
      return BUILTIN_THEMES[DEFAULT_THEME_FOR_KIND[kind]];
    }
  }

  async function newFromCurrent(): Promise<void> {
    try {
      const current = await currentTheme();
      const name = t('settings.themes.newFromCurrent.name', { name: themeDisplayName(current, i18n) }).slice(
        0,
        NAME_MAX,
      );
      const file: ThemeFile = {
        version: 1,
        name,
        kind: current.kind,
        extends: isBuiltinThemeId(current.id) ? current.id : DEFAULT_THEME_FOR_KIND[current.kind],
        tokens: inContractOrder(current, 'tokens'),
        editor: inContractOrder(current, 'editor'),
        grid: inContractOrder(current, 'grid'),
        env: inContractOrder(current, 'env'),
      };
      let saved: ThemeSummary | null = null;
      for (let n = 1; saved === null && n <= FREE_NAME_TRIES; n++) {
        try {
          saved = await core.themes.save({ theme: file, fileName: n === 1 ? name : `${name}-${n}` });
        } catch (error) {
          if (!isSuiteError(error) || error.code !== 'THEME_EXISTS') throw error;
        }
      }
      if (saved === null) throw new Error(t('settings.themes.newFromCurrent.noName'));
      const { path } = await core.themes.reveal();
      platform.showItemInFolder(inFolder(path, saved.id));
      toasts.show({ kind: 'success', title: t('settings.themes.newFromCurrent.done', { name }) });
    } catch (error) {
      failed(t('settings.themes.newFromCurrent.failed'), error);
    }
  }

  async function openFolder(): Promise<void> {
    try {
      platform.showItemInFolder((await core.themes.reveal()).path);
    } catch (error) {
      failed(t('settings.themes.openFolder.failed'), error);
    }
  }

  // Set before the confirm, so a double press asks, and removes, once.
  let removing = false;

  async function remove(option: ThemeOption): Promise<void> {
    if (option.source !== 'custom' || removing) return;
    removing = true;
    try {
      const ok = await shell.dialogs.confirm({
        title: t('settings.themes.remove.title'),
        message: t('settings.themes.remove.message', { name: option.theme.name }),
        confirmLabel: t('settings.themes.remove.confirm'),
        destructive: true,
      });
      if (ok) await core.themes.remove({ id: option.id as `custom:${string}` });
    } catch (error) {
      failed(t('settings.themes.remove.failed'), error);
    } finally {
      removing = false;
    }
  }

  return { draft, importTheme, newFromCurrent, openFolder, remove };
}
