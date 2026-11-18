import { readFile } from 'node:fs/promises';

// The health ladder's `windowsPath` rung (local sites design §10.4): a site whose files sit across WSL's file system
// boundary is slow, because every file a request touches crosses it. On Windows that is a folder inside WSL
// (`\\wsl$\…`, `\\wsl.localhost\…`); inside WSL it is a Windows drive (`/mnt/c/…`). The rung only warns: {brand}
// moves nothing.

const WINDOWS_INTO_WSL = /^\\\\(?:\?\\UNC\\)?wsl(?:\$|\.localhost)\\/i;
const WSL_ONTO_WINDOWS = /^\/mnt\/[a-z]\//i;

let underWsl: Promise<boolean> | null = null;

/** Whether this is Linux under WSL: its /proc/version names Microsoft. Read once per core. */
export function runsUnderWsl(platform: NodeJS.Platform): Promise<boolean> {
  if (platform !== 'linux') return Promise.resolve(false);
  underWsl ??= readFile('/proc/version', 'utf8').then(
    (version) => /microsoft/i.test(version),
    () => false,
  );
  return underWsl;
}

/** Whether `root` is across the WSL boundary; null where there is no boundary (the rung is skipped). */
export function wslPath(root: string, platform: NodeJS.Platform, wsl: boolean): boolean | null {
  if (platform === 'win32') return WINDOWS_INTO_WSL.test(root);
  if (platform === 'linux' && wsl) return WSL_ONTO_WINDOWS.test(root);
  return null;
}
