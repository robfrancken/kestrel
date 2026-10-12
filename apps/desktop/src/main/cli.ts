import { existsSync } from 'node:fs';
import path from 'node:path';

import { installCli, uninstallCli } from './cli-install';
import { t } from './strings';

// The macOS app menu's Install and Uninstall Command-Line Tool items (CONN-10): they run in the main process and
// report the result in a message box.

export interface MessageBox {
  type: 'info' | 'error';
  message: string;
  detail: string;
}

export interface CommandLineTool {
  installLabel: string;
  uninstallLabel: string;
  install(): Promise<void>;
  uninstall(): Promise<void>;
}

/** The menu items' handlers, or undefined when the app has no launcher (development builds, Windows, Linux). */
export function commandLineTool(deps: {
  launcher: string;
  name: string;
  dirs: readonly string[];
  show(box: MessageBox): Promise<void>;
}): CommandLineTool | undefined {
  if (!existsSync(deps.launcher)) return undefined;
  const options = { launcher: deps.launcher, name: deps.name, dirs: deps.dirs };
  const command = deps.name;
  return {
    installLabel: t('cli.install'),
    uninstallLabel: t('cli.uninstall'),
    async install() {
      try {
        const result = await installCli(options);
        const detail = [t('cli.installed.body', { command, path: result.path })];
        if (result.fallback)
          detail.push(
            t('cli.installed.fallback', {
              command,
              dir: deps.dirs[0] ?? '',
              folder: path.dirname(result.path),
            }),
          );
        await deps.show({ type: 'info', message: t('cli.installed.title'), detail: detail.join('\n\n') });
      } catch (error) {
        await deps.show({
          type: 'error',
          message: t('cli.installFailed.title'),
          detail: error instanceof Error ? error.message : String(error),
        });
      }
    },
    async uninstall() {
      const { removed, failed } = await uninstallCli(options);
      if (failed.length > 0) {
        await deps.show({
          type: 'error',
          message: t('cli.uninstallFailed.title'),
          detail: t('cli.uninstallFailed.body', { paths: failed.join('\n') }),
        });
      } else {
        await deps.show({
          type: 'info',
          message: t('cli.uninstalled.title'),
          detail:
            removed.length > 0
              ? t('cli.uninstalled.body', { paths: removed.join('\n') })
              : t('cli.notInstalled.body', { command }),
        });
      }
    },
  };
}
