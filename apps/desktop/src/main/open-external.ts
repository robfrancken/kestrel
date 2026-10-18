import { shell } from 'electron';

import { isAllowedExternalUrl } from './dialog-options';

/**
 * Opens a link in the system's default app: the main process's only route to `shell.openExternal`
 * (lint: suite/no-raw-open-external), so every link passes the allow-list (https: and mailto:, spec 01 §7).
 */
export async function openExternalUrl(url: string): Promise<void> {
  if (!isAllowedExternalUrl(url)) throw new Error('Only https: and mailto: links can be opened.');
  await shell.openExternal(url);
}
